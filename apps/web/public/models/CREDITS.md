# Model credits

## Lena and Stranger

`lena.glb` uses `Female_Adult_07` and `stranger.glb` uses `Male_Adult_07`
from the Microsoft Rocketbox Avatar Library. The rigs, textures, and motion
capture clips are from [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox/tree/0943055db6ec570bcef9f2c8b41c9e5467c808f9).

The avatars were converted from the plain FBX exports to GLB, scaled and
aligned to the ground, and assigned PBR materials. The color and normal
textures were resized and encoded as WebP. The hair and eyelash cutout uses
the color and alpha from the Rocketbox opacity atlas. The motion clips were
retargeted to the avatar rigs, renamed, and made in-place.

MIT License

Copyright (c) 2020 Microsoft

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## BMW Vision Neue Klasse (not included)

The screenshots and the demo recording show
["BMW Vision Neue Klasse"](https://sketchfab.com/3d-models/bmw-vision-neue-klasse-1c95afb9d4544d70a75b764f965c1b5f)
by [koelkastasbers](https://sketchfab.com/koelkastasbers) on Sketchfab, listed under the
[Sketchfab Free Standard licence](https://sketchfab.com/licenses). The uploader notes that it comes
from a GTA San Andreas community mod, so the files are not distributed here. Without them the game
draws a simple built-in car. BMW and Neue Klasse are trademarks of BMW AG.

To use the model, check its licence, then download and convert it with your own
[Sketchfab API token](https://sketchfab.com/settings/password):

```sh
pnpm assets:models    # installs the glTF tools and rebuilds the character models
SKETCHFAB_API_TOKEN=... pnpm assets:bmw
pnpm build
```

This writes `bmw-neue-klasse.glb` and `bmw-neue-klasse-lod.glb` to this folder. Git ignores both.
