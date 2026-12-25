"""Build a private ERP dispatch snapshot from verified SRM exports and report JSON."""
import argparse, base64, collections, datetime, hashlib, io, json
from pathlib import Path
import openpyxl

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--ship',required=True); ap.add_argument('--observed',required=True)
    ap.add_argument('--report',type=Path,required=True); ap.add_argument('--excel',type=Path)
    ap.add_argument('--source',action='append',default=[],help='due YYYY-MM-DD,round 1 or 2,count,download path or empty for zero')
    ap.add_argument('--output',type=Path,required=True); ap.add_argument('--sku-map',type=Path)
    ap.add_argument('--checkpoint',type=Path,help='new private manifest path; retain only after verified ERP readback')
    opt=ap.parse_args()
    if opt.checkpoint and opt.checkpoint.resolve() == opt.output.resolve():
        ap.error('--checkpoint and --output must differ')
    day=datetime.date.fromisoformat(opt.ship)
    stamp=datetime.datetime.fromisoformat(opt.observed)
    assert stamp.tzinfo is not None
    due_general=str(day+datetime.timedelta(days=1))
    due_gimhae=str(day+datetime.timedelta(days=3 if day.weekday()==4 else 2))
    expected={(d,i) for d in (due_general,due_gimhae) for i in (1,2)}
    seen=set(); ids=set(); grouped={}; d=json.loads(opt.report.read_text())
    labels={}
    for r in d['raw']:
        if len(r)>=10:
            name,qty,unit,box=r[2],r[4],r[5],r[6]
        else:
            name,qty,unit,box=r[2],r[3],r[4],r[5]
        if name not in labels:labels[name]={}
        assert unit not in labels[name] or labels[name][unit]==box
        labels[name][unit]=box
    assoc=collections.defaultdict(set)
    sku_seen=collections.defaultdict(set)
    if opt.sku_map:
        for sku,label in json.loads(opt.sku_map.read_text()).items(): sku_seen[sku.strip()].add(label)
    inputs=collections.Counter()
    for rr in d['raw']:
        if len(rr)>=10:
            center,store,name,sku,q,u,b,due,*_=rr
            if sku is not None: sku_seen[str(sku).strip()].add(name)
        else: center,store,name,q,u,b,due=rr
        signature=(center,store,q,u,due)
        assoc[signature].add(name);inputs[signature+(name,)]+=1
    evidence=[]
    for spec in opt.source:
        due,round_,count,path=spec.split(',',3); n=int(count); i=int(round_)
        assert (due,i) in expected and (due,i) not in seen
        seen.add((due,i))
        if n<0: raise ValueError('Negative source row count')
        if not n:
            assert not path
            evidence.append(dict(due=due,round=i,count=0,sha256=None))
            continue
        source_bytes=Path(path).read_bytes()
        evidence.append(dict(due=due,round=i,count=n,sha256=hashlib.sha256(source_bytes).hexdigest()))
        w=openpyxl.load_workbook(io.BytesIO(source_bytes),data_only=True,read_only=True)
        rows=list(w.active.values)[2:]
        assert len(rows)==n
        for r in rows:
            assert str(r[10].date())==due and r[14]==f'{i}차주문'
            ident=(str(r[31]),str(r[32]));assert all(v not in ('','None') for v in ident) and ident not in ids
            ids.add(ident)
            assert r[21] is not None and str(r[21]).strip()
            if str(r[21]).strip()=='직송' or due!=(due_gimhae if r[3]=='E300' else due_general):continue
            gate=str(r[20] or '').strip()
            center=(r[4].replace('물류센터','')+' '+gate).strip()
            store=str(r[16]).strip(); qty,u=r[24],r[27]; sid=str(r[15] or '').strip()
            assert sid and store and isinstance(qty,(int,float)) and qty>0 and u in ('KG','BOX','PAC')
            sig=(center,store,qty,u,due)
            options=assoc[sig]
            item_code=str(r[7]).strip() if r[7] is not None else ''
            if item_code and item_code in sku_seen: options=options & sku_seen[item_code]
            if len(options)>1:
                brand=str(r[8]).partition(')')[0].lstrip('(')
                expected_items=[q for q in options if q.startswith(brand)]
                if len(expected_items)==1: options=set(expected_items)
            if len(options)>1:
                desc=str(r[8])
                if '항정살' in desc:options={x for x in options if '항정살' in x}
                elif '찹스테이크' in desc:options={x for x in options if '찹스테이크' in x}
                elif '무연골' in desc:options={x for x in options if '무연골' in x}
                elif '큐브스테이크' in desc:options={x for x in options if '큐브스테이크' in x}
                elif '20MM슬라이스' in desc:options={x for x in options if '20mm 슬라이스' in x}
                elif '돌돌말이' in desc:options={x for x in options if '돌돌말이' in x}
                elif '5KG*1PAC' in desc and '목전지' in desc:options={x for x in options if '목전지' in x}
            assert len(options)==1, (str(r[7]),sig,options)
            name=next(iter(options)); inputs[sig+(name,)]-=1
            key=hashlib.sha256(json.dumps([r[3],gate,sid,str(r[7]),r[8],u],ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
            box=labels[name][u]
            # The private weight editor needs SRM codes and the verified arrival
            # day. Keep the existing grouping key and public summary unchanged.
            x=grouped.setdefault(key,dict(key=key,name=name,itemCode=item_code,center=center,store=store,
                centerCode=str(r[3] or '').strip(),siteCode=sid,due=due,unit=u,qty=0,boxKg=box))
            x['qty']+=qty
    assert seen==expected and not any(inputs.values()), (seen,expected)
    summary=[dict(name=r[0],allocations=r[1],pack=r[2],qty=r[3],unit=r[4],boxKg=r[5],kg=r[6]) for r in d['out']]
    converted=[x['kg'] for x in summary]; total=None if any(x is None for x in converted) else sum(converted)
    actual=collections.Counter()
    codes=collections.defaultdict(set)
    for line in grouped.values():
        group=(line['name'],line['unit'])
        actual[group]+=line['qty']
        codes[group].add(line['itemCode'])
    assert actual==collections.Counter({(x['name'],x['unit']):x['qty'] for x in summary})
    for x in summary:
        # Do not report partial stock if any order in this summary lacks a code.
        values=codes[x['name'],x['unit']]
        x['itemCodes']=sorted(values) if '' not in values else []
    xls=None
    if opt.excel is not None:
        xls=base64.b64encode(opt.excel.read_bytes()).decode()
        assert xls.startswith('UEsD')
        wb=openpyxl.load_workbook(opt.excel,data_only=True,read_only=True)
        if total is not None and summary: assert wb.active.cell(8+len(summary),8).value==total
    out=dict(day=opt.ship,observed=opt.observed,rows=list(grouped.values()),summary=summary,total=total,excel=xls,filename=opt.excel.name if opt.excel else None)
    opt.output.write_text(json.dumps(out,ensure_ascii=False),encoding='utf8')
    if opt.checkpoint:
        if not __debug__: raise RuntimeError('Publication proof requires full source validation')
        import os
        import tempfile
        manifest=dict(day=opt.ship,observed=opt.observed,rows=list(grouped.values()),
                      sources=sorted(evidence,key=lambda x:(x['due'],x['round'])))
        fd,tmp=tempfile.mkstemp(dir=opt.checkpoint.parent,prefix='.dispatch-checkpoint-')
        try:
            with os.fdopen(fd,'w',encoding='utf8') as handle:
                json.dump(manifest,handle,ensure_ascii=False)
                handle.flush()
                os.fsync(handle.fileno())
            os.link(tmp,opt.checkpoint)  # fail closed if this revision already exists
        finally:
            os.unlink(tmp)
    print(f"Validated {len(grouped)} outlet/center/item lines, {len(summary)} summary lines, {total} kg.")
if __name__=='__main__':main()
