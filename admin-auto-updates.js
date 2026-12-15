"use strict";

function bindAppAutoUpdates(client, panel) {
  const switches = [...panel.querySelectorAll("[data-auto-update]")];
  const message = panel.querySelector("[role=status]");
  const refresh = panel.querySelector("button");
  let pending = false;
  const known = new Map();

  async function load() {
    if (pending) return;
    pending = true;
    refresh.disabled = true;
    switches.forEach(input => { input.disabled = true; });
    message.textContent = "Загружаю настройки…";
    try {
      const {data,error} = await client.from("app_auto_updates").select("app,enabled");
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("Policy unavailable");
      known.clear();
      for (const row of data) {
        if (typeof row.enabled === "boolean") known.set(row.app,row.enabled);
      }
      for (const input of switches) input.checked = known.get(input.dataset.autoUpdate) === true;
      message.textContent = switches.every(input => known.has(input.dataset.autoUpdate))
        ? "Настройки загружены." : "Некоторые переключатели недоступны.";
    } catch (error) {
      known.clear();
      switches.forEach(input => { input.checked = false; });
      message.textContent = ["42P01","PGRST205"].includes(error?.code)
        ? "Таблица настроек отсутствует. Нужно применить migration-38-app-auto-updates.sql."
        : error?.code === "42501" ? "Нет доступа к настройкам. Проверь права модератора."
        : "Не удалось загрузить настройки автообновления. Проверь соединение и повтори.";
    } finally {
      pending = false;
      refresh.disabled = false;
      for (const input of switches) input.disabled = !known.has(input.dataset.autoUpdate);
    }
  }

  for (const input of switches) input.addEventListener("change",async () => {
    const app = input.dataset.autoUpdate;
    const enabled = input.checked;
    if (pending || !known.has(app)) return;
    pending = true;
    refresh.disabled = true;
    switches.forEach(control => { control.disabled = true; });
    message.textContent = "Сохраняю…";
    try {
      const {data,error} = await client.from("app_auto_updates").update({enabled}).eq("app",app).select("app,enabled").single();
      if (error || data?.app !== app || data.enabled !== enabled) throw new Error("Policy save failed");
      known.set(app,enabled);
      message.textContent = "Настройка сохранена.";
    } catch {
      input.checked = known.get(app);
      message.textContent = "Сохранение не подтверждено. Нажми «Перечитать настройки» и проверь значение.";
    } finally {
      pending = false;
      refresh.disabled = false;
      for (const control of switches) control.disabled = !known.has(control.dataset.autoUpdate);
    }
  });
  refresh.addEventListener("click",load);
  return load;
}
