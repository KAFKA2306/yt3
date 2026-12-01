# Bundled runtime fonts

These two unmodified font files are required by the existing Byosan configuration and font preflight. The Byosan configuration names `IBMPlexSansJP-Regular.otf` directly. The runtime and test require the `Geist` family under this same directory but do not name a Geist filename; `Geist-Regular.otf` is the selected upstream OTF that registers that family. No other font binaries are included.

| Local file | Pinned upstream source | Git blob SHA-1 | SHA-256 | Bytes | License file |
| --- | --- | --- | --- | ---: | --- |
| `IBMPlexSansJP-Regular.otf` | [IBM Plex Sans JP 3.0.0](https://github.com/IBM/plex/blob/%40ibm/plex-sans-jp%403.0.0/packages/plex-sans-jp/fonts/complete/otf/hinted/IBMPlexSansJP-Regular.otf) | `1e6b13eed03fc1f3d8edac9f6759053c7b7fb115` | `104b96ea945c497a82ff50bc40e52fd2f2c7aa492df08d605a9ab8638375be5e` | 4,234,536 | [`LICENSE.txt`](https://github.com/IBM/plex/blob/%40ibm/plex-sans-jp%403.0.0/packages/plex-sans-jp/LICENSE.txt) |
| `Geist-Regular.otf` | [Geist v1.9.2](https://github.com/vercel/geist-font/blob/v1.9.2/fonts/Geist/otf/Geist-Regular.otf) | `82878335eb0faf730aa9932f5078f90869ae035c` | `63eed3b8f533234e2ae120fae23e79c92d8dda96bccce4147480c62a2fbddba5` | 157,508 | [`OFL.txt`](https://github.com/vercel/geist-font/blob/v1.9.2/OFL.txt) |
| `LICENSE.txt` | [IBM Plex Sans JP 3.0.0 package license](https://github.com/IBM/plex/blob/%40ibm/plex-sans-jp%403.0.0/packages/plex-sans-jp/LICENSE.txt) | `c35c4c618fab33da8695177b3a6cefe0810b7b28` | `7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da` | 4,456 | This file |
| `OFL.txt` | [Geist v1.9.2 license](https://github.com/vercel/geist-font/blob/v1.9.2/OFL.txt) | `999fa2373263f4ce66077075c9ede594c6a49510` | `021caa749f89fecd7c2e40a50499de29e84d2bc19251659b47d499c2fbfffc17` | 4,384 | This file |

Both upstream notices license the fonts under SIL Open Font License 1.1. The IBM notice reserves the font name “Plex”; the bundled IBM font is unmodified.
