# Disk image fixtures

Four `.dmg` files copied byte for byte from t3code `apps/web/test/fixtures/disk-images/` at commit `5769aab5`. `demo.dmg` was made with `hdiutil create -fs HFS+ -format UDZO`: Demo.app, an Applications symlink and a dot folder. The other three hold the same volume after an empty volume or an unreadable catalog.

MIT, see `../../../src/file-panels/preview/LICENSE.t3code`.
