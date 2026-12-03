import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";

const reserved = new BlockList();
for (const [ip, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
]) reserved.addSubnet(ip, prefix, "ipv4");
for (const [ip, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  reserved.addSubnet(ip, prefix, "ipv6");
}
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");

function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, "ipv4");
  return family === 6 && globalIpv6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

export function publicProviderUrl(value) {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password ||
      (!host.includes(".") && !isIP(host)) || host.endsWith(".localhost") ||
      (isIP(host) && !isPublicAddress(host))) {
    throw new Error("Укажи публичный HTTPS-адрес провайдера");
  }
  return url;
}

export function normalizeProviderBaseUrl(value) {
  const baseUrl = value.trim().replace(/\/+$/, "");
  // CoArena documents /api for Anthropic SDKs, which append /v1 themselves.
  return baseUrl === "https://coarena.ai/api" ? `${baseUrl}/v1` : baseUrl;
}

function lookupPublicAddress(hostname, options, callback) {
  lookup(hostname, { all: true, family: options.family }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
      return callback(new Error("Адрес провайдера ведёт во внутреннюю сеть"));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/** HTTPS without redirects. Validate the addresses used by the actual socket. */
export async function fetchPublicProvider(target, { method = "GET", headers, body, signal } = {}) {
  const url = publicProviderUrl(target);
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers, signal, lookup: lookupPublicAddress }, (res) => {
      try {
        const status = res.statusCode;
        const hasBody = ![204, 205, 304].includes(status);
        if (!hasBody) res.resume();
        resolve(new Response(hasBody ? Readable.toWeb(res) : null, { status, headers: res.headers }));
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.once("error", reject);
    req.end(body);
  });
}
