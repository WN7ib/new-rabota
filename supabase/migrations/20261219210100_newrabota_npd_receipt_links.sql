alter table public.orders add column npd_receipt_url text
  constraint orders_npd_url check (npd_receipt_url is null or
  (length(npd_receipt_url) <= 512 and npd_receipt_url ~ '^https://lknpd[.]nalog[.]ru/api/v1/receipt/[0-9]{12}/[a-zA-Z0-9_-]+(/(print|pdf))?/?$'));
create unique index orders_npd_receipt_once on public.orders
 ((split_part(npd_receipt_url,'/',7)),(split_part(npd_receipt_url,'/',8))) where npd_receipt_url is not null;