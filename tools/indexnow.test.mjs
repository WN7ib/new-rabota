import assert from "node:assert/strict";
import {changed,notify} from "./indexnow.mjs";
const home="https://newrabota.site/";
const job=n=>home+"vacancy.html?id="+String(n).repeat(36);
const map=(...urls)=>"<urlset>"+[home,...urls].map(u=>"<url><loc>"+u+"</loc></url>").join("")+"</urlset>";
const urls=changed(map(job(1),job(2)),map(job(2),job(3),home+"cabinet.html",job(4).replace("newrabota.site","other.example")));
assert.deepEqual(urls,[home,job(3),job(1)]);
assert.deepEqual(changed(map(job(1)),map(job(1))),[]);
assert.throws(()=>changed(map(),""));
let calls=0;
const mock=async (url,req)=>{
  calls++;
  assert.equal(url,"https://yandex.com/indexnow");
  assert.deepEqual(JSON.parse(req.body).urlList,urls);
  return {status:202};
};
await notify([],mock);
await notify(urls,mock);
assert.equal(calls,1);
