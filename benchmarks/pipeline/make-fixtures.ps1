param(
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class Spec3Jpeg {
    static string Line(Stream file) {
        var line = new StringBuilder();
        int value;
        while ((value = file.ReadByte()) >= 0 && value != 10) {
            if (value != 13) line.Append((char)value);
        }
        if (value < 0) throw new InvalidDataException("Incomplete PPM header");
        return line.ToString();
    }

    public static void Encode(string ppm, string output, int megapixels) {
        using (var file = File.OpenRead(ppm)) {
            if (Line(file) != "P6") throw new InvalidDataException("Expected P6");
            var size = Line(file).Split(' ');
            int width = int.Parse(size[0]), height = int.Parse(size[1]);
            if (width * height != megapixels * 1000000 || Line(file) != "255" ||
                file.Length - file.Position != 3L * width * height)
                throw new InvalidDataException("Unexpected PPM dimensions or payload");
            using (var image = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
                var pixels = image.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly, image.PixelFormat);
                try {
                    byte[] row = new byte[3 * width];
                    for (int y = 0; y < height; y++) {
                        for (int count = 0; count < row.Length;) {
                            int n = file.Read(row, count, row.Length - count);
                            if (n == 0) throw new EndOfStreamException();
                            count += n;
                        }
                        for (int x = 0; x < row.Length; x += 3) {
                            byte red = row[x];
                            row[x] = row[x + 2];
                            row[x + 2] = red;
                        }
                        Marshal.Copy(row, 0, IntPtr.Add(pixels.Scan0, y * pixels.Stride), row.Length);
                    }
                } finally { image.UnlockBits(pixels); }
                var codec = Array.Find(ImageCodecInfo.GetImageEncoders(), item => item.FormatID == ImageFormat.Jpeg.Guid);
                using (var parameters = new EncoderParameters(1)) {
                    parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 92L);
                    image.Save(output, codec, parameters);
                }
            }
        }
    }
}
'@
foreach ($size in 12,24) {
    $ppm = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../fixtures/generated/gradient-${size}mp.ppm"))
    [Spec3Jpeg]::Encode($ppm, (Join-Path $OutputDirectory "${size}mp-untagged.jpg"), $size)
}
