// Собирает sitemap.xml: страницы сайта + все одобренные вакансии и мероприятия из базы (публичный ключ).
import { readFileSync, writeFileSync } from "node:fs";
const cfg = readFileSync("config.js", "utf8");
const url = cfg.match(/supabaseUrl\s*:\s*"([^"]+)"/)[1], key = cfg.match(/supabaseKey\s*:\s*"([^"]+)"/)[1];
// домен newrabota.site (27.11; new-rabota.ru заблокирован РКН) — менять тут и в robots.txt
const SITE = "https://newrabota.site/";
// Не перезаписываем рабочую карту, если список вакансий недоступен.
async function vacancies(){
  const rows=[];
  for(let offset=0;;offset+=500){
    const path="vacancies?select=id,expires_at&status=eq.approved&order=id.asc&limit=500&offset="+offset;
    const response=await fetch(url+"/rest/v1/"+path,{
      headers:{apikey:key,Authorization:"Bearer "+key},signal:AbortSignal.timeout(30000)
    });
    if(!response.ok)throw Error("vacancies HTTP "+response.status);
    const batch=await response.json();
    if(!Array.isArray(batch)||batch.some(v=>!/^[a-f0-9-]{36}$/i.test(v.id)))throw Error("Invalid vacancies response");
    rows.push(...batch);
    if(batch.length<500)return rows;
  }
}
const today=new Date().toISOString().slice(0,10);
const pages=["","events.html","map.html","karta.html","app.html","resume.html","guide.html",
  "consent.html","business.html","about.html","links.html","nikita-yagodin.html","newnet/","novye/"];
if(new Set(pages).size!==pages.length) throw Error("Duplicate static URL in sitemap");
const live=(await vacancies()).filter(v=>!v.expires_at||v.expires_at>=today);
const rows=pages.concat(live.map(v=>"vacancy.html?id="+v.id))
  .map(path=>`<url><loc>${SITE}${path}</loc></url>`);
writeFileSync("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`);
console.log("sitemap:", rows.length, "адресов");
