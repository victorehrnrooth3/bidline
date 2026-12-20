-- Bidline seed (step 01, deliverable 5):
-- venue "Demo Bistro" with the MASTER.md §11 defaults (simple mode),
-- plus four demo tables. Idempotent: safe to re-run.

insert into public.venues (name, config)
select
  'Demo Bistro',
  '{
    "bidIncrementsCents": [100, 200, 500],
    "waiterEnabled": false,
    "gracePeriodMinutes": 20,
    "creditIntervalMinutes": 10,
    "creditAmountCents": 50,
    "maxCreditsCents": 300,
    "acceptingJoins": true,
    "venueMode": "simple",
    "seatPolicy": "bestFit",
    "responseWindowMinutes": 10,
    "nextMessageTemplate": "You''re next! Make your way over in the next {{minutes}} minutes to keep your place."
  }'::jsonb
where not exists (select 1 from public.venues where name = 'Demo Bistro');

insert into public.tables (venue_id, label, capacity, status)
select v.id, t.label, t.capacity, t.status
from (select id from public.venues where name = 'Demo Bistro' limit 1) as v
cross join (
  values
    ('Window', 2, 'free'),
    ('Patio',  4, 'free'),
    ('Main',   6, 'free'),
    ('Bar',    2, 'occupied')
) as t(label, capacity, status)
where not exists (select 1 from public.tables where venue_id = v.id);
