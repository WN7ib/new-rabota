(function () {
  const { sb, el, copy } = window.NR;
  const root = document.getElementById("referrals");
  const identity = "nr-referral-identity", pending = "nr-referral-pending";
  const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const business = /\/(business|cabinet)\.html$/.test(location.pathname);

  function capture() {
    const code = new URLSearchParams(location.hash.slice(1)).get("invite");
    if (!uuid.test(code || "")) return;
    if (!localStorage.getItem(pending)) localStorage.setItem(pending, code);
    history.replaceState(null, "", location.pathname + location.search + (root ? "#invites" : ""));
  }
  function key() {
    let k = localStorage.getItem(identity);
    if (!k) {
      k = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2,"0")).join("");
      localStorage.setItem(identity, k);
    }
    return k;
  }
  async function track() {
    try {
      capture();
      const code = localStorage.getItem(pending);
      if (!sb || (!code && !(business && localStorage.getItem(identity)))) return;
      const { data, error } = await sb.rpc("nr_track_invite", {
        k: key(), invitation: code, business_page: business,
        t: business ? JSON.parse(localStorage.getItem("nr-emp") || "null") : null
      });
      if (!error && code && code === localStorage.getItem(pending)) {
        localStorage.removeItem(pending);
        if (data === "self_invite") window.NR.toast("Это твоя ссылка");
      }
    } catch (_) { /* Повтор при следующей загрузке, если сеть недоступна. */ }
  }
  window.nrTrackInvite = track;
  async function render() {
    await track();
    if (!root) return;
    try {
      const { data, error } = await sb.rpc("nr_referral_dashboard", { k: key() });
      if (error || !data) throw Error();
      const link = new URL("./", location.href);
      link.hash = "invite=" + data.code;
      const input = el("input");
      input.readOnly = true;
      input.value = link.href;
      input.setAttribute("aria-label", "Моя ссылка");
      input.onclick = () => input.select();
      const btn = el("button", "btn btn-primary", "Скопировать ссылку");
      btn.type = "button";
      btn.onclick = () => copy(link.href);
      root.replaceChildren(el("p","hint","Отправь одну ссылку друзьям и работодателям. Раздел «Работодателям» определит роль автоматически."),
        input, btn, el("p","hint",`Соискатели — ${data.workers} · Работодатели — ${data.employers} · Ждут входа в кабинет — ${data.pending_employers}`),
        el("p","hint","Статистика привязана к этому браузеру. Выплаты пока не включены."));
    } catch (_) {
      root.replaceChildren(el("p","hint","Не удалось загрузить приглашения. Проверь сеть и доступ к хранилищу браузера."));
    }
  }
  window.addEventListener("hashchange", render);
  render();
})();
