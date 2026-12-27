// Only the primary domain sends notifications. The key is public by design.
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
const host = "newrabota.site";
const key = "11663347d25e1bce1376453f75f59586";
const site = "https://" + host + "/";
function jobs(xml) {
  if (!xml.includes("<loc>" + site + "</loc>") || !xml.includes("</urlset>"))
    throw Error("Unexpected sitemap");
  return new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1])
    .filter(url => url.startsWith(site) && /^vacancy\.html\?id=[a-f0-9-]{36}$/i.test(url.slice(site.length))));
}
export function changed(before, after) {
  const prev = jobs(before), next = jobs(after);
  const urls = [...new Set([...next,...prev])].filter(url => prev.has(url) !== next.has(url));
  return urls.length ? [site,...urls] : [];
}
export async function notify(urls, send=fetch) {
  for(let i=0; i<urls.length; i+=10000) {
    const body = JSON.stringify({host,key,urlList:urls.slice(i,i+10000)});
    for(let attempt=0; ; attempt++) {
      try {
        const r=await send("https://yandex.com/indexnow", {
          method:"POST",headers:{"Content-Type":"application/json; charset=utf-8"},
          signal:AbortSignal.timeout(20000),body
        });
        if (![200,202].includes(r.status)) throw Error("IndexNow HTTP "+r.status);
        console.log("IndexNow HTTP",r.status);
        break;
      } catch(e) {
        if(attempt>=2)throw e;
        await delay(5000*(attempt+1));
      }
    }
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const read = path => readFileSync(path,"utf8").trim();
  if(read("CNAME")===host) {
    if(read(key+".txt")!==key)throw Error("IndexNow key mismatch");
    const urls=changed(read(process.argv[2]),read("sitemap.xml"));
    console.log("IndexNow URLs:",urls.length);
    await notify(urls);
  }
}
