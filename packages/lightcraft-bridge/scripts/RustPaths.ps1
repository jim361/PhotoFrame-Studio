# rustc uses the last matching prefix. Put nested caches after their parent.
function Set-RemappedRustPaths([System.Collections.Specialized.OrderedDictionary]$Paths) {
    $flags = foreach ($name in $Paths.Keys) {
        $path = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Paths[$name]))
        "--remap-path-prefix=$path=/$name"
    }
    # Cargo separates arguments with ASCII US, preserving spaces in each path.
    $env:CARGO_ENCODED_RUSTFLAGS = $flags -join [char]31
    # Only the logical names belong in the public build records.
    ($Paths.Keys | ForEach-Object { "--remap-path-prefix=<$_>=/$_" }) -join [char]31
}
