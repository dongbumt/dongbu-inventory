-- Read-only verification with fictional products. No PIN, print log or master writes.
with fixture as (
  select '{"labelProductId":"a","useSpecByProduct":{"a":"지시 규격","b":""}}'::jsonb as wo,
         '{"id":"a","useSpec":"제육","useSpecs":["제육","수육"]}'::jsonb as a,
         '{"id":"b","useSpec":"구이"}'::jsonb as b
), checks as (
  select sample.* from fixture cross join lateral (values
    ('saved order value', a, '{"useSpec":"지시 규격"}'::jsonb, true),
    ('saved omission', b, '{"useSpec":""}', true),
    ('registered override', a, '{"useSpec":"수육","useSpecSelectionVersion":1}', true),
    ('legacy scalar', b, '{"useSpec":"구이","useSpecSelectionVersion":1}', true),
    ('explicit omission', a, '{"useSpec":"","useSpecSelectionVersion":1}', true),
    ('foreign spec', a, '{"useSpec":"구이","useSpecSelectionVersion":1}', false),
    ('unregistered spec', a, '{"useSpec":"미등록","useSpecSelectionVersion":1}', false),
    ('stale default', a, '{"useSpec":"제육"}', false),
    ('missing spec', a, '{}', false),
    ('missing choice', a, '{"useSpecSelectionVersion":1}', false),
    ('invalid choice', a, '{"useSpec":null,"useSpecSelectionVersion":1}', false),
    ('bad version', a, '{"useSpec":"","useSpecSelectionVersion":2}', false)
  ) sample(name,product,snapshot,expected)
)
select count(*) as tested,
       count(*) filter(where (label_print_private.valid_outer_use_spec(wo,product,snapshot) is true)<>expected) as failures,
       strpos(pg_get_functiondef('label_print_private.save_log_batch(text,jsonb,text)'::regprocedure),
         'label_print_private.valid_outer_use_spec(v_order,v_product,v_new->''workOrderSnapshot'') is not true')>0 as wired
from fixture cross join checks;
