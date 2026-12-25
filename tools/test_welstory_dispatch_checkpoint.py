import copy
import unittest
from welstory_dispatch_checkpoint import verify
DAY='2026-12-25'
A=dict(key='a'*64,name='품목 A',center='센터 A',store='매장 A',unit='BOX',qty=2,boxKg=5)
S=[dict(due=d,round=r,count=1 if r==1 else 0,sha256='b'*64 if r==1 else None) for d in ['2026-12-26','2026-12-28'] for r in [1,2]]
class RecoveryTest(unittest.TestCase):
 def setUp(self):
  self.prior=dict(day=DAY,observed='2026-12-25T07:00:00+09:00',rows=[copy.deepcopy(A)],sources=copy.deepcopy(S))
  self.live=dict(ship_date=DAY,observed_at='2026-12-24T22:00:00Z',checked_at='2026-12-24T22:40:00Z',order_lines=[copy.deepcopy(A)])
 def test_later_check_same_revision(self):
  self.assertEqual(verify(self.prior,self.live)['verified_lines'],1)
 def test_missing_round(self):
  self.prior['sources'].pop()
  with self.assertRaisesRegex(ValueError,'coverage'): verify(self.prior,self.live)
 def test_different_key_same_totals(self):
  self.live['order_lines'][0]['key']='c'*64
  with self.assertRaisesRegex(ValueError,'do not exactly match'): verify(self.prior,self.live)
 def test_different_box_weight(self):
  self.live['order_lines'][0]['boxKg']=4
  with self.assertRaisesRegex(ValueError,'do not exactly match'): verify(self.prior,self.live)
 def test_duplicate_order(self):
  self.live['order_lines'].append(copy.deepcopy(A))
  with self.assertRaisesRegex(ValueError,'duplicate'): verify(self.prior,self.live)
 def test_stale_checkpoint(self):
  self.live['observed_at']='2026-12-24T22:01:00Z'
  with self.assertRaisesRegex(ValueError,'not the published revision'): verify(self.prior,self.live)
if __name__=='__main__': unittest.main()
