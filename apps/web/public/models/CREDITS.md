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

## BMW Vision Neue Klasse

`bmw-neue-klasse.glb` and `bmw-neue-klasse-lod.glb` are built from
["BMW Vision Neue Klasse"](https://sketchfab.com/3d-models/bmw-vision-neue-klasse-1c95afb9d4544d70a75b764f965c1b5f)
by [koelkastasbers](https://sketchfab.com/koelkastasbers) on Sketchfab, published under the
[Sketchfab Free Standard licence](https://sketchfab.com/licenses). The uploader notes that the
model comes from a GTA San Andreas community mod. It is used here only for this non-commercial
prototype. BMW and Neue Klasse are trademarks of BMW AG.

Changes by `scripts/assets/build-bmw.mjs`: rotated so the front faces +Z, scaled to 4.9 m,
far-distance `_vlo` meshes removed, textures resized and encoded as WebP, meshes compressed
with meshopt. The parked-car version is simplified to about a quarter of the triangles and has
no interior.
