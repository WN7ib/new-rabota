// Оплата New.работа через ЮKassa. Секреты читаются только из Supabase Edge Function Secrets.
// Новые заказы: обычная страница ЮKassa или отдельный метод СБП.
// payment.succeeded/canceled: платеж повторно читается из API ЮKassa и сверяется по сумме, магазину и metadata.
// Platega оставлена только для сверки старых заказов.
//
// Запросы:
//  • с сайта (кабинет): POST {action:"create", order, vid, k, method:"sbp"|"card"} → {url} — ссылка на страницу оплаты Platega;
//  • с сайта: POST {action:"check", order, vid, k} → {status} — сверить заказ с Platega (если уведомление не дошло);
//  • от Platega (callback, заголовки X-MerchantId / X-Secret): {id, status, amount, ...} → 200 "ok".
// Оплату НЕ подтверждаю по телу уведомления: статус всегда перепроверяю запросом GET /transaction/{id} к Platega.

const SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MID = Deno.env.get("PLATEGA_MERCHANT_ID") ?? "";
const SECRET = Deno.env.get("PLATEGA_SECRET") ?? "";
const API = (Deno.env.get("PLATEGA_URL") ?? "https://app.platega.io").replace(/\/$/, "");
const SITE = Deno.env.get("SITE_URL") ?? "https://newrabota.site/";
const TG = Deno.env.get("TG_TOKEN") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROD: Record<string, string> = { hire:"Приём кандидата", listing:"Публикация на 30 дней", shift:"Смена под ключ", top7: "В топ на 7 дней", urgent: "Срочно + пост в канале", verify: "Значок «✓ проверен»", business: "Бизнес на месяц" };

async function db(method: string, path: string, body?: unknown): Promise<any> {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) { console.error("db", method, r.status); return null; }
  try { return t ? JSON.parse(t) : null; } catch { return null; }
}
const enc = encodeURIComponent;

function platega(method: string, path: string, body?: unknown) {
  return fetch(API + path, {
    method,
    headers: { "X-MerchantId": MID, "X-Secret": SECRET, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Сравнение строк без утечки по времени. */
function same(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

/** Заказ, если ключ вакансии верный. */
async function myOrder(order: string, vid: string, k: string): Promise<any | null> {
  if (!UUID.test(order) || !UUID.test(vid) || typeof k !== "string" || k.length < 32 || k.length > 200) return null;
  const ok = await db("POST", "rpc/nr_key_ok", { vid, k });
  if (ok !== true) return null;
  const r = await db("GET", `orders?select=id,vacancy_id,product,price,status,pay_tx,npd_receipt_url&id=eq.${order}&vacancy_id=eq.${vid}`);
  return r?.[0] ?? null;
}

async function notifyOwner(text: string) {
  if (!TG) return;
  const cfg = await db("GET", "bot_config?select=value&key=eq.owner_id");
  const owner = Deno.env.get("OWNER_ID") || cfg?.[0]?.value;
  if (!owner) return;
  await fetch(`https://api.telegram.org/bot${TG}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: owner, text }) }).catch(() => {});
}

/** Сверяю транзакцию с Platega и обновляю заказ. Возвращает итоговый статус заказа. */
async function sync(o: any): Promise<string> {
  if (!o.pay_tx) return o.status;
  const r = await platega("GET", `/transaction/${enc(o.pay_tx)}`);
  if (!r.ok) { console.error("platega status", r.status, (await r.text()).slice(0, 200)); return o.status; }
  const t = await r.json().catch(() => ({}));
  const st = String(t.status ?? "").toUpperCase();
  const amount = Number(t.paymentDetails?.amount ?? t.amount ?? 0);
  if (st === "CONFIRMED" && o.status !== "paid") {
    if (amount + 0.001 < o.price) {
      await db("PATCH", `orders?id=eq.${o.id}`, { pay_note: `CONFIRMED, но сумма ${amount} < ${o.price}` });
      await notifyOwner(`⚠️ Platega: заказ ${o.id.slice(0, 8)} оплачен не полностью (${amount} из ${o.price} ₽). Проверь вручную.`);
      return o.status;
    }
    // статус paid → триггер nr_order_paid сам включает услугу (топ, срочно, значок)
    await db("PATCH", `orders?id=eq.${o.id}&status=neq.paid`, { status: "paid", pay_note: "CONFIRMED" });
    await notifyOwner(`💰 Оплата ${o.price} ₽: ${PROD[o.product] ?? o.product}, заказ ${o.id.slice(0, 8)}. Услуга включилась сама.`);
    return "paid";
  }
  if (st === "CHARGEBACKED" && o.status === "paid") {
    await db("PATCH", `orders?id=eq.${o.id}`, { status: "cancelled", pay_note: "CHARGEBACKED" });
    await notifyOwner(`↩️ Platega: возврат по заказу ${o.id.slice(0, 8)} (${o.price} ₽). Услуга снята.`);
    return "cancelled";
  }
  if (st && st !== "CONFIRMED") await db("PATCH", `orders?id=eq.${o.id}`, { pay_note: st });
  return o.status;
}


// ЮКасса. Включение только после проверки договора и настройки уведомлений.
// Секреты доступны только серверу. Старые счета остаются у прежнего провайдера.
const shop = Deno.env.get("YOOKASSA_SHOP_ID")?.trim() || "1570229";
// Секретный ключ читается только из Supabase Edge Function Secrets.
const secret = (Deno.env.get("YOOKASSA_SECRET_KEY") || Deno.env.get("YOOKASSA_LIVE_KEY_1570229") || "").trim();
const enabled = !!secret?.startsWith("live_") && Deno.env.get("YOOKASSA_DISABLED") !== "yes";
const promo = (o:any) => ["hire","listing","top7","urgent","verify","business"].includes(o.product);
const isYoo = (o:any) => String(o.pay_tx).startsWith("yk:");
const shiftReady=(o:any)=>o.product==="shift" && !o.vacancy_id && ["confirmed","replaced","done"].includes(o.shift_status);
const shiftFields="id,product,price,status,shift_status,vacancy_id,pay_tx,employer_id";
async function shiftAccess(b:any){
  if(typeof b.t!=="string"||b.t.length<32||b.t.length>256)return json({error:"login"},401);
  const emp=await db("POST","rpc/nr_emp",{t:b.t});
  if(typeof emp!=="string"||!UUID.test(emp))return json({error:"login"},401);
  const base="orders?product=eq.shift&vacancy_id=is.null&employer_id=eq."+emp;
  if(b.action==="shift_list"){
    const data=await db("GET",base+"&select="+shiftFields+",company,city,address,task,shift_at,schedule,people,worker_pay,npd_receipt_url&order=created_at.desc&limit=150");
    if(!data)return json({error:"database"},503);
    const response=json({orders:data.map(({pay_tx,employer_id,npd_receipt_url,...o}:any)=>({...o,online:String(pay_tx||"").startsWith("yk:"),receipt:o.status==="paid"?npd_receipt_url:null}))});
    response.headers.set("Cache-Control","private, no-store");return response;
  }
  if(!UUID.test(b.order||""))return json({error:"invalid"},400);
  const o=(await db("GET",base+"&select="+shiftFields+"&id=eq."+b.order))?.[0];
  if(!o)return json({error:"not_found"},404);
  return processYoo(o,b.action==="shift_create",b.site,undefined,b.method==="sbp"?"sbp":"smart");
}
async function yoo(id:string, order?:any, site="https://newrabota.site", method="smart") {
  if (!shop || !secret || !secret.startsWith("live_")) throw Error("configuration");
  const headers:Record<string,string> = {Authorization:"Basic "+btoa(shop+":"+secret),"Content-Type":"application/json"};
  if (order) headers["Idempotence-Key"] = (order.product==="shift"?"shift-":"promo-")+order.id+"-"+(order.product==="listing"?"publish":order.product==="hire"?"hire":method)+(order.pay_tx?.startsWith("retry:")?"-"+order.pay_tx.slice(6,18):"");
  const r = await fetch("https://api.yookassa.ru/v3/payments"+(order?"":"/"+id), {
    method:order?"POST":"GET", headers, redirect:"error", signal:AbortSignal.timeout(12000),
    body:order?JSON.stringify({
      amount:{value:order.price.toFixed(2),currency:"RUB"}, capture:true,
      ...(method==="sbp"?{payment_method_data:{type:"sbp"}}:{}),
      description:order.product==="hire"?"New.работа — подбор кандидата, заказ "+order.id.slice(0,8):order.product==="listing"?"New.работа — публикация вакансии на 30 дней":order.product==="shift"?"New.работа — Смена под ключ, заказ "+order.id.slice(0,8):"New.работа — продвижение вакансии, "+PROD[order.product],
      confirmation:{type:"redirect",return_url:site+"/cabinet.html"+(order.product==="shift"?"#shift=":"#paid=")+order.id},
      metadata:{order:order.id,vid:order.vacancy_id??"shift",product:order.product,payment_method:method}
    }):undefined
  });
  if (!r.ok) throw Error("provider");
  return await r.json();
}
async function processYoo(o:any, create:boolean, site?:string, io={yoo,db,notifyOwner}, method="smart") {
  const shift=o.product==="shift" && o.vacancy_id===null;
  if ((!promo(o)&&!shift) || !Number.isSafeInteger(o.price) || o.price<=0) return json({error:"invalid_order"},409);
  if (o.status==="paid" || o.status==="cancelled") return json({status:o.status,error:o.status==="paid"?"already_paid":"cancelled"});
  if(shift && create && (!enabled || !shiftReady(o)))return json({error:"not_ready"},409);
  const retry=(shift||o.product==="hire")&&/^retry:[0-9a-f-]{36}$/.test(o.pay_tx||"");
  const fresh = (!o.pay_tx||retry) && (o.status==="new" || o.status==="invoiced");
  if (fresh && !create) return json({status:o.status});
  const id = fresh?"":String(o.pay_tx).slice(3);
  if (!fresh && (!isYoo(o)||!UUID.test(id)||o.status!=="invoiced")) return json({error:"conflict"},409);
  if (!shop || !secret?.startsWith("live_")) return json({error:"not_configured"},503);
  const p = await io.yoo(id,fresh?o:undefined,site,method);
  if (typeof p.id!=="string" || !UUID.test(p.id) || (!fresh && p.id!==id) || p.test!==false ||
      String(p.recipient?.account_id)!==shop || p.metadata?.order!==o.id ||
      p.metadata?.vid!==(shift?"shift":o.vacancy_id) || p.metadata?.product!==o.product ||
      p.amount?.currency!=="RUB" || p.amount?.value!==o.price.toFixed(2)) return json({error:"mismatch"},502);
  const tx="yk:"+p.id;
  const where="orders?id=eq."+o.id+(shift?"&vacancy_id=is.null":"&vacancy_id=eq."+o.vacancy_id)+"&price=eq."+o.price+"&product=eq."+o.product;
  if (fresh) {
    const rows=await io.db("PATCH",where+"&status=eq."+o.status+(retry?"&pay_tx=eq."+enc(o.pay_tx):"&pay_tx=is.null")+(shift?"&shift_status=in.(confirmed,replaced,done)":""),{pay_tx:tx,status:"invoiced",pay_note:"ЮКасса"});
    if (!rows?.length) return json({error:"retry"},409);
  }
  if((shift||o.product==="hire")&&p.status==="canceled"){
    const rows=await io.db("PATCH",where+"&status=eq.invoiced&pay_tx=eq."+enc(tx),{pay_tx:"retry:"+p.id,pay_note:"Платёж отменён, заказ сохранён"});
    return rows?.length?json({status:"invoiced",error:"payment_canceled"}):json({error:"retry"},503);
  }
  if (p.status==="succeeded" && Number(p.refunded_amount?.value??0)!==0)return json({error:"refunded"},409);
  if ((p.status==="succeeded" && p.paid===true) || p.status==="canceled") {
    const status=p.status==="succeeded"?"paid":"cancelled";
    const rows=await io.db("PATCH",where+"&status=eq.invoiced&pay_tx=eq."+enc(tx),{status,pay_note:"ЮКасса "+p.status});
    if (!rows?.length) return json({error:"retry"},503);
    if(status==="paid") await io.notifyOwner("ЮKassa · "+o.price+" ₽ · "+PROD[o.product]+" · заказ "+o.id.slice(0,8)+". Сформируй чек в «Мой налог» и добавь ссылку в админке → Заказы → Нужен чек.").catch(()=>{});
    return json({status,error:status==="paid"?"already_paid":"cancelled"});
  }
  if (create && p.status==="pending" && p.confirmation?.confirmation_url) {
    const u=new URL(p.confirmation.confirmation_url);
    if (u.protocol==="https:" && /(^|\.)(yookassa\.ru|yoomoney\.ru)$/.test(u.hostname)) return json({url:u.href});
  }
  return json({status:"invoiced"});
}

async function adminDiagnostic(req:Request, order?:string) {
  const auth=req.headers.get("authorization")||"";
  if (!/^Bearer [^ ]+$/i.test(auth)) return json({error:"login"},401);
  const profile=await fetch(SB+"/auth/v1/user",{headers:{apikey:KEY,Authorization:auth},redirect:"error",signal:AbortSignal.timeout(6000)});
  if(!profile.ok) return json({error:"login"},401);
  const uid=(await profile.json()).id;
  if(!UUID.test(uid||"") || !(await db("GET","admins?select=user_id&user_id=eq."+uid))?.some((a:any)=>a.user_id===uid))
    return json({error:"admin"},403);
  if(!enabled) return json({error:"disabled"},503);
  if(order!==undefined){
    if(!UUID.test(order))return json({error:"invalid"},400);
    const o=(await db("GET","orders?select="+shiftFields+"&product=eq.shift&vacancy_id=is.null&id=eq."+order))?.[0];
    if(!o)return json({error:"not_found"},404);
    return processYoo(o,true);
  }
  // No financial writes. Only the read-only account endpoint contacts the provider.
  let provider="unreachable";
  try {
    const response=await fetch("https://api.yookassa.ru/v3/me",{method:"GET",headers:{Authorization:"Basic "+btoa(shop+":"+secret)},redirect:"error",signal:AbortSignal.timeout(7000)});
    if(response.ok){
      const info=await response.json();
      provider=String(info.account_id)===shop && info.test===false && info.status==="enabled"?"ready":"check";
    }else provider=[401,403].includes(response.status)?"auth":"unreachable";
  }catch{}
  const passed:string[]=[];
  for(const product of ["hire","listing","top7","urgent","verify","business","shift"]){
    const o:any={id:crypto.randomUUID(),vacancy_id:product==="shift"?null:crypto.randomUUID(),price:100,product,status:product==="shift"?"invoiced":"new",shift_status:"confirmed"};
    const p:any={id:crypto.randomUUID(),test:false,status:"pending",paid:false,recipient:{account_id:shop},
      amount:{currency:"RUB",value:"100.00"},metadata:{order:o.id,vid:o.vacancy_id??"shift",product},
      confirmation:{confirmation_url:"https://yookassa.ru/mock"}};
    let writes=0,notifications=0;
    const mock={yoo:async()=>p,db:async(method:string,_path:string,body?:unknown)=>{
      if(method!=="PATCH") throw Error("unexpected operation");
      writes++;Object.assign(o,body);return [o];
    },notifyOwner:async()=>{notifications++}};
    const run=async(create=false)=>await (await processYoo(o,create,undefined,mock)).json();
    if(!(await run(true)).url||o.status!=="invoiced")continue;
    p.status="succeeded";p.paid=true;p.amount.value="1.00";
    if((await run()).error!=="mismatch")continue;
    p.amount.value="100.00";
    if((await run()).status!=="paid"||(await run()).error!=="already_paid")continue;
    if(writes===2&&notifications===1)passed.push(product);
  }
  return json({provider,passed});
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
  let b: any = {};
  try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }

  if (!b || typeof b!=="object") return json({error:"bad_json"},400);
  if(b.action==="admin_shift_link")return await adminDiagnostic(req,String(b.order||""));
  if(["shift_list","shift_create","shift_check"].includes(b.action)){
    const origin=req.headers.get("origin")||"";
    return await shiftAccess({...b,site:["https://new-rabota.ru","https://www.new-rabota.ru"].includes(origin)?origin:"https://newrabota.site"});
  }
  if (b.action==="admin_diagnostic") return await adminDiagnostic(req);
  if (b.action==="options") return json({yookassa:enabled && !!shop && !!secret?.startsWith("live_")});
  if (b.type==="notification" && b.event==="refund.succeeded"){
    const id=b.object?.payment_id;
    if(typeof id!=="string"||!UUID.test(id))return json({error:"invalid"},400);
    const tx="yk:"+id;
    const rows=await db("GET","orders?select=id,price&pay_tx=eq."+enc(tx));
    if(!rows)return json({error:"retry"},503);
    if(!rows.length)return json({ok:true});
    const p=await yoo(id);
    if(p.id!==id||p.test!==false||String(p.recipient?.account_id)!==shop||p.metadata?.order!==rows[0].id||
       p.amount?.currency!=="RUB"||Number(p.amount?.value)!==rows[0].price||
       p.refunded_amount?.currency!=="RUB"||!(Number(p.refunded_amount.value)>0))return json({error:"unconfirmed"},409);
    return await db("POST","rpc/nr_friends_refund",{txid:tx})===true?json({ok:true}):json({error:"retry"},503);
  }
  if (b.type==="notification" && ["payment.succeeded","payment.canceled"].includes(b.event)) {
    if (typeof b.object?.id!=="string" || !UUID.test(b.object.id)) return json({error:"invalid"},400);
    const rows=await db("GET","orders?select=id,vacancy_id,product,price,status,pay_tx&pay_tx=eq."+enc("yk:"+b.object.id));
    if (!rows) return json({error:"retry"},503);
    if (!rows.length) return json({ok:true});
    const result=await processYoo(rows[0],false);
    return result.ok?json({ok:true}):result;
  }
  // ───── уведомление от Platega
  const hm = req.headers.get("x-merchantid"), hs = req.headers.get("x-secret");
  if (hm !== null || hs !== null || (b.id && b.status && !b.action)) {
    // заголовки есть, но чужие — отказ; без заголовков тоже не страшно: статус всё равно перепроверяю у Platega
    if ((hm !== null || hs !== null) && (!same(hm ?? "", MID) || !same(hs ?? "", SECRET))) return json({ error: "auth" }, 401);
    const tx = String(b.id ?? b.transactionId ?? "");
    if (!MID || !SECRET || !tx || tx.startsWith("yk:")) return new Response("ok", { headers: CORS });
    const o = (await db("GET", `orders?select=id,vacancy_id,product,price,status,pay_tx&pay_tx=eq.${enc(tx)}`))?.[0];
    if (o && !isYoo(o)) await sync(o);
    return new Response("ok", { headers: CORS });   // 200 — иначе Platega повторит
  }

  // ───── запросы с сайта
  const o = await myOrder(String(b.order ?? ""), String(b.vid ?? ""), String(b.k ?? ""));
  if (!o) return json({ error: "not_found" }, 404);

  if (b.action==="receipt") {
    if(!isYoo(o)||!promo(o)||o.status!=="paid") return json({error:"not_found"},404);
    const response=json({receipt:o.npd_receipt_url||null});
    response.headers.set("Cache-Control","private, no-store");
    return response;
  }
  // Never interrupt reconciliation or receipt retrieval after a vacancy closes.
  if (b.action==="create" && o.product!=="hire" && promo(o) && ["new","invoiced"].includes(o.status)) {
    const rows=await db("GET","vacancies?select=id,status,expires_at,age_min&id=eq."+o.vacancy_id);
    if (!rows) return json({error:"retry"},503);
    const v=rows[0];
    if (!v || (o.product==="listing" ? (v.status!=="awaiting_payment" || o.price!==(v.age_min===18?800:[14,16].includes(v.age_min)?500:0)) : (v.status!=="approved" || (v.expires_at && v.expires_at<new Date().toISOString().slice(0,10)))))
      return json({error:"vacancy_unavailable"},409);
  }
  if (promo(o) && !isYoo(o) && !enabled && !o.pay_tx) return json({error:"not_configured"},503);
  if (isYoo(o) || (enabled && promo(o) && (!o.pay_tx || (o.product==="hire" && /^retry:[0-9a-f-]{36}$/.test(o.pay_tx))))) {
    if (!["create","check"].includes(b.action)) return json({error:"action"},400);
    const origin=req.headers.get("origin")||"";
    return await processYoo(o,b.action==="create",["https://new-rabota.ru","https://www.new-rabota.ru"].includes(origin)?origin:undefined,undefined,b.method==="sbp"?"sbp":"smart");
  }
  if (o.product==="hire")return json({error:"not_configured"},503);
  if (b.method==="yookassa" || !MID || !SECRET) return json({error:"not_configured"},503);
  if (b.action === "check") return json({ status: await sync(o) });

  if (b.action === "create") {
    if (o.pay_tx && enabled && promo(o)) return json({error:"existing_invoice"},409);
    if (o.status === "paid") return json({ error: "already_paid" }, 409);
    if (o.status === "cancelled") return json({ error: "cancelled" }, 409);
    if (!(o.price > 0)) return json({ error: "bad_price" }, 400);
    const method = b.method === "card" ? 11 : 2;   // 2 — СБП (QR), 11 — банковская карта
    const back = new URL("cabinet.html", SITE).href;
    const r = await platega("POST", "/transaction/process", {
      paymentMethod: method,
      id: crypto.randomUUID(),
      paymentDetails: { amount: o.price, currency: "RUB" },
      description: `New.работа: ${PROD[o.product] ?? o.product}, заказ ${o.id.slice(0, 8)}`,
      return: `${back}#paid=${o.id}`,
      failedUrl: `${back}#payfail=${o.id}`,
      payload: o.id,
    });
    const t = await r.text();
    if (!r.ok) { console.error("platega create", r.status, t.slice(0, 300)); return json({ error: "platega", code: r.status }, 502); }
    let p: any = {}; try { p = JSON.parse(t); } catch { /* */ }
    const url = p.redirect ?? p.url;
    const tx = p.transactionId ?? p.id;
    if (!url || !tx) { console.error("platega create: нет ссылки", t.slice(0, 300)); return json({ error: "platega" }, 502); }
    await db("PATCH", `orders?id=eq.${o.id}`, { status: "invoiced", pay_tx: String(tx), pay_method: method, pay_note: String(p.status ?? "PENDING") });
    return json({ url });
  }
  return json({ error: "action" }, 400);
  } catch { return json({error:"unavailable"},503); }
});

