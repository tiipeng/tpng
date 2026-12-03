# Skills

The skills tpng gives its team: ways of working an agent reads when a job needs them. `catalog.json` lists each one with
its plain name, its source and the roles that get it by default; the founder changes this per person in HQ.

Five come from tpng itself (`build-loop`, `stories`, `product-brief`, `product-acceptance`, `milestone-review`). The others
come from open collections. Before one comes in, every file is checked, scripts included (programs, network use, access to
secrets, hidden text, installs); it must have an open license, download nothing at run time and send nothing out; it is
pinned to one version (in `catalog.json`); and its instructions are adapted for a team that works on its own. Each adapted skill says so at its top, with its source, version and license.

**Licenses.** The repository's license does not cover the skills from other sources: each keeps its own license, in the
`LICENSE` or `LICENSE.txt` file in its folder (MIT, Apache 2.0, or CC BY-SA 4.0 for `insecure-defaults`, whose adapted
version is shared under the same license).

To add one: copy its folder at a fixed commit, read all of it, add the note at its top, add it to `catalog.json`, and run
`npm run check`.
