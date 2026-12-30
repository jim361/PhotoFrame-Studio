<p align="right"><a href="README.md">한국어</a> &nbsp;·&nbsp; <strong>English</strong> &nbsp;·&nbsp; <a href="README.ja.md">日本語</a></p>

# PhotoFrame Studio 1.0.0

A Windows photo editor for fine-tuning film scans and digital photos, then framing them with camera and film details.

<p align="center">
  <a href="docs/assets/readme/skytree-cover.jpg"><img src="docs/assets/readme/skytree-cover.jpg" width="31.36%" alt="Magazine cover with TOKYO set against the blue sky above Tokyo Skytree"></a>
  <a href="docs/assets/readme/crossing-bar.jpg"><img src="docs/assets/readme/crossing-bar.jpg" width="28.73%" alt="Camera details and a color palette beneath a ginkgo-lined street"></a>
  <a href="docs/assets/readme/tower-band.jpg"><img src="docs/assets/readme/tower-band.jpg" width="37.91%" alt="A vertical band echoes the red lights of Tokyo Tower"></a>
</p>
<p align="center"><strong>Tokyo on film</strong> &nbsp; / &nbsp; Magazine cover · Info bar · Vertical band</p>

**[Windows x64 installer · unsigned](https://github.com/jim361/PhotoFrame-Studio/releases/download/release-1.0.0/PhotoFrame-Studio-1.0.0-x64-setup.exe)** · [Frame photos in your browser](https://jim361.github.io/PhotoFrame-Web/ "PhotoFrame Web") · [Frame layout code](apps/editor/src/frame-ui/solverCanvas.ts) · [Test results](docs/WINDOWS_DESKTOP.md)

## A few favorites from several rolls

- **Per photo** · Crop, straighten with two points, and adjust the strength of a look.
- **Per roll** · Save the camera, lens, and film stock as a preset. Apply it to selected photos in one go.
- **Batch export** · Export JPEGs or PNGs while keeping each photo’s frame.
- **Originals** · Process photos on the PC and store edits separately.

[![Studio on Windows showing frame previews and ivory border settings for a shopping street at night](docs/assets/readme/studio-frames.png)](docs/assets/readme/studio-frames.png)

**Five photos I shot in Tokyo** · Five frame styles · JPEG, 1,600 px on the long edge

<p align="center">
  <a href="docs/assets/readme/sunset-blur.jpg"><img src="docs/assets/readme/sunset-blur.jpg" width="51%" alt="A blurred frame picks up the colors of the skyline at sunset"></a>
  <a href="docs/assets/readme/shops-ivory.jpg"><img src="docs/assets/readme/shops-ivory.jpg" width="47.38%" alt="An ivory border surrounds a shopping street lined with red columns"></a>
</p>
<p align="center">Blurred background · Ivory border</p>

## Personal logos

- Open the logo folder under **표시 → 글·로고 → 로고 폴더 열기** in the Windows app.
- Add a PNG you have permission to use. Name it after the manufacturer, then click **새로고침** to refresh.
- Match a logo using camera metadata or select it manually. Missing files leave the photo and text intact. [Folder guide](docs/LOGOS.md)

## Dust and scratch removal

- **Detection** · Look for dust spots or switch to scratches and fibers on film scans.
- **100% view** · Inspect the same area in both panes. Only approved suggestions are applied.

[![Studio comparing a thin white line in the sky with a proposed repair at 100% zoom](docs/assets/readme/studio-comparison.png)](docs/assets/readme/studio-comparison.png)

<p align="center">White line above Tokyo Skytree · Original on the left, repair preview on the right · Repair not applied to the cover</p>

<details>
<summary><strong>Engineering notes · 14% lower peak private memory during 100% comparison</strong></summary>

- **Image quality** · Keep the entire photo available to LightCraft so repairs use the same surrounding pixels.
- **Memory** · Transfer large previews in 4 MiB chunks and store only the 128×128 pixel tiles that differ from the original.
- **Fallback** · Keep the full result when changed tiles cover more than 25% of the image.

| Windows app private memory | 0.1.87 | 0.1.88 |
| --- | ---: | ---: |
| Session peak | 2,092 MiB | 1,798 MiB |
| Return after dismissing a candidate | 1,987 MiB | 543 MiB |
| Move to the next candidate | 1,629 MiB | 1,708 MiB |

- Four photos reviewed five times each, on the same PC for both versions.
- The last two rows show median peaks per action for a 30 MP photo. Moving to the next candidate used more memory.
- Both versions produced identical comparison pixels in six states, including panning and switching candidates.

[Comparison view](apps/editor/src/DustComparison.tsx) · [Tile storage](apps/editor/src/dustTiles.ts)

</details>

## Tech stack

- **Editor** · React · TypeScript
- **Windows app** · Tauri 2 · WebView2
- **Image processing** · LightCraft 0.24.0 · Rust · WebAssembly

[Capture presets](apps/editor/src/frame-ui/capturePresets.ts) · [3D LUT processing](docs/CODE_WALKTHROUGH.md) · [Build guide](docs/RELEASE_BASELINE.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

[User guide and engineering notes (Korean)](docs/STUDIO_GUIDE.md)

Photography · y_stone02
