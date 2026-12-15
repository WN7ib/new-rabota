-- New.работа: attribution + conservative server FAQ; no external AI or phone required.
-- Unknown questions remain unanswered in moderator queue. Historical authors remain unknown.
begin;
alter table public.site_chat add column if not exists answered_by text;
create or replace function public.nr_site_faq() returns trigger
language plpgsql set search_path=public as $$
declare v text := trim(regexp_replace(lower(translate(new.q, 'Ёё', 'Ее')), '[[:space:]?!.,]+', ' ', 'g'));
begin
  if new.a is not null then return new; end if;
  new.a := case
    when v in ('привет','здравствуйте','добрый день','добрый вечер','доброе утро') then
      'Привет! Я помощница New.работа. Могу подсказать, как найти вакансию, откликнуться или разместить объявление. Что тебе нужно?'
    when v in ('где искать работу','как найти работу','где вакансии','как найти вакансии','как посмотреть вакансии') then
      'Открой раздел вакансий на главной странице New.работа. Выбери город, возраст и интересующий формат. Проверь условия конкретной вакансии перед откликом.'
    when v in ('как откликнуться','как откликнуться на вакансию','как подать отклик') then
      'Открой подходящую вакансию и воспользуйся указанным способом отклика. Уточни условия работы и оплаты у работодателя. Не переводи деньги за трудоустройство.'
    when v in ('как разместить вакансию','как добавить вакансию','я работодатель') then
      'Открой раздел для работодателей на New.работа и заполни форму вакансии. Объявление отправится на модерацию.'
    when v in ('спасибо','благодарю','спасибо большое') then 'Пожалуйста! Если понадобится помощь с New.работа, напиши.'
    else null
  end;
  if new.a is not null then new.answered_by := 'faq'; new.answered_at := now(); end if;
  return new;
end $$;
drop trigger if exists nr_site_faq on public.site_chat;
create trigger nr_site_faq before insert on public.site_chat for each row execute function public.nr_site_faq();
revoke execute on function public.nr_site_faq() from public, anon, authenticated;
commit;
