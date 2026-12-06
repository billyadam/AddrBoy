# AddrBoy console font

`addrboy-fixed.otf` is an altered outline conversion of Butano's common fixed
8x16 bitmap font, using the conversion from AuthBoy web. Original bitmap glyphs:
Copyright (c) 2020-2026 Gustavo Valiente. The zlib license is in `LICENSE.txt`.

ASCII glyph fill pixels become square outline contours; the baked shadow is
omitted. The fixed advance is seven pixels, with web ascent/descent metrics.
This is a modified font, not an original Butano distribution. It is served locally.

To regenerate from the checked-in `butano/common/` sources, install the optional
converter outside the project and run:

```sh
npm install --prefix /tmp/addrboy-font-tools --no-save opentype.js@2.0.0
node web/tools/build-fonts.mjs /tmp/addrboy-font-tools/node_modules/opentype.js/dist/opentype.mjs
```

The converter is only needed for asset regeneration, never to run or test the app.
