import http from "node:http";
import net from "node:net";
import { guardedLookup, isBlockedIp } from "./validate";

// yt-dlp and gallery-dl follow redirects and addresses found inside pages on their own,
// past the checks on the pasted link. This small local proxy applies the same rule to every one.

/** An address written as a number never reaches the lookup, so it is checked here. */
const blockedLiteral = (host: string) => net.isIP(host) !== 0 && isBlockedIp(host);

export function createGuardProxy(): http.Server {
  const server = http.createServer((req, res) => {
    const refuse = (code: number) => {
      res.writeHead(code).end();
    };
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      return refuse(400);
    }
    if (url.protocol !== "http:" || blockedLiteral(url.hostname.replace(/^\[|\]$/g, ""))) return refuse(403);
    const upstream = http.request(url, { method: req.method, headers: req.headers, lookup: guardedLookup }, (from) => {
      res.writeHead(from.statusCode ?? 502, from.headers);
      from.pipe(res);
    });
    upstream.on("error", () => (res.headersSent ? res.destroy() : refuse(502)));
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.on("connect", (req, client, head) => {
    client.on("error", () => client.destroy());
    const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? "");
    const host = match?.[1];
    if (!host || blockedLiteral(host)) return void client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const upstream = net.connect({ host, port: Number(match[2]), lookup: guardedLookup }, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
    client.on("close", () => upstream.destroy());
  });
  return server;
}

let address: Promise<string> | undefined;

/** `--proxy <our guard>` for yt-dlp and gallery-dl. Started on first use, one per process. */
export async function proxyArgs(): Promise<string[]> {
  address ??= new Promise((resolve, reject) => {
    const server = createGuardProxy().on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`));
    server.unref();
  });
  return ["--proxy", await address];
}
