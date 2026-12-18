import assert from 'node:assert/strict';
let handle;
const env={YOOKASSA_MODE:"live",YOOKASSA_SHOP_ID:"123",YOOKASSA_SECRET_KEY:"live_mock",SUPABASE_URL:"https://db.invalid"};
globalThis.Deno={env:{get:k=>env[k]},serve:f=>handle=f};
await import('../supabase/functions/pay/index.ts');
const order=crypto.randomUUID(),vid=crypto.randomUUID(),id=crypto.randomUUID(),k="a".repeat(32);
let o={id:order,vacancy_id:vid,price:500,status:"new",product:"top7",pay_tx:null};
let p={id,test:false,paid:false,status:"pending",recipient:{account_id:"123"},metadata:{order,vid,product:"top7"},amount:{currency:"RUB",value:"500.00"},confirmation:{confirmation_url:"https://yookassa.ru/mock"}};
let patches=0;
globalThis.fetch=async(url,init)=>{
 const b=init.body&&JSON.parse(init.body);
 if(url.includes('nr_key_ok'))return Response.json(b.k===k);
 if(url.includes('/orders?')){
 if(init.method==="PATCH"){patches++;Object.assign(o,b)}
 return Response.json([o])}
 assert.ok(url.startsWith("https://api.yookassa.ru/"));
 if(b){assert.equal(b.amount.value,"500.00");assert.equal(init.headers["Idempotence-Key"],"promo-"+order)}
 return Response.json(p)
};
const call=async body=>(await handle(new Request("https://local.invalid",{method:"POST",body:JSON.stringify(body)}))).json();
const create={order,vid,k,action:"create",price:1},hook={type:"notification",event:"payment.succeeded",object:{id,paid:true}};
assert.equal((await call({...create,k:"b".repeat(32)})).error,"not_found");
assert.equal((await call(create)).url,p.confirmation.confirmation_url);
assert.equal((await call(create)).url,p.confirmation.confirmation_url);
await call(hook);assert.equal(o.status,"invoiced");
p.status="succeeded";p.paid=true;p.test=true;
assert.equal((await call(hook)).error,"mismatch");
p.test=false;p.amount.value="1.00";
assert.equal((await call(hook)).error,"mismatch");
p.amount.value="500.00";await call(hook);await call(hook);
assert.equal(o.status,"paid");assert.equal(patches,2);
o.status="invoiced";p.status="canceled";p.paid=false;
await call(hook);assert.equal(o.status,"cancelled");
console.log("OK")