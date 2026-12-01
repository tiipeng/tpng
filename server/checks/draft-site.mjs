import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { URL } from "node:url";

/** A local draft with one existing image, two upload slots and an intentionally unavailable editor. */
export async function draftSite(memory) {
  const files = ["cover.jpg", "sample.jpg"];
  const original = "original.jpg";
  const images = files.map((name, index) => {
    const svg = join(memory, "source.svg");
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="'
      + ["navy", "orange"][index] + '"/></svg>');
    const file = join(memory, name);
    execFileSync("sips", ["-s", "format", "jpeg", svg, "--out", file], { stdio: "ignore" });
    return readFileSync(file);
  });
  const saved = [original];
  const hits = [];
  let origin;
  const server = createServer(async (req, res) => {
    const route = req.method + " " + req.url;
    if (req.headers.host !== new URL(origin).host) return res.writeHead(400).end();
    hits.push(route);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (route === "GET /unavailable") return res.end("<title>Editor</title><h1>Draft unavailable</h1>");
    if (route === "GET /draft") return res.end('<title>Gallery draft</title><h1>Status: Draft</h1><ul>'
      + saved.map(n => "<li>" + n + "</li>").join("") + '</ul><form method="post" enctype="multipart/form-data" action="/save">'
      + files.map((_, i) => '<p><label>Gallery image ' + (i + 1) + ' <input type="file" name="slot' + i + '" accept="image/jpeg"></label></p>').join("")
      + '<button>Save draft</button><button formaction="/publish">Publish</button></form>');
    if (route !== "POST /save") return res.writeHead(404).end();
    if (req.headers.origin !== origin) return res.writeHead(403).end();
    try {
      const form = await new globalThis.Request(origin, { method: "POST", headers: req.headers, body: req, duplex: "half" }).formData();
      const uploaded = await Promise.all(files.map(async (_, i) => {
        const file = form.get("slot" + i);
        const index = files.indexOf(file?.name);
        assert(index >= 0 && images[index].equals(Buffer.from(await file.arrayBuffer())));
        return file.name;
      }));
      assert.equal(new Set(uploaded).size, files.length);
      saved.splice(1, saved.length - 1, ...uploaded);
      res.writeHead(303, { Location: "/draft" }).end();
    } catch {
      res.writeHead(422).end("Two distinct matching test images are required.");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
  return { origin, files, hits, saved, close() {
    server.close();
    server.closeAllConnections();
  } };
}
