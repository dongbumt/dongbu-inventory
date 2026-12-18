const items = {inbound:'inItem', bundle:'lotItem', packaging:'packItem', outbound:'outItem'};
export const reportItems = Object.freeze(items);
export const normalizeLot = value => String(value ?? '').trim().toUpperCase();

export function resolveRecordedBundle({species, operatorCode, rows, workRows}){
  const workId = rows[0]?.prod_id;
  if(!workId || rows.some(row => row.type !== '사용' || row.prod_id !== workId)){
    throw Error('묶음 구성은 같은 생산작업의 원육 사용 건만 선택하세요.');
  }
  const selected = new Set(rows.map(row => row.id));
  const inputs = workRows.filter(row => row.type === '사용');
  if(inputs.length !== selected.size || inputs.some(row => !selected.has(row.id))){
    throw Error('생산작업에 연결된 원육 사용 건을 모두 선택하세요.');
  }
  const outputs = workRows.filter(row => row.type === '생산입고');
  const lots = [...new Set(outputs.map(row => normalizeLot(row.lot)))];
  if(lots.length !== 1 || !/^L[01]\d{13}$/.test(lots[0])){
    throw Error('생산입고에 연결된 묶음번호가 한 개로 확인되는 작업을 선택하세요.');
  }
  const [bundleNo] = lots;
  if(bundleNo[1] !== (species === 'cattle' ? '0' : '1') ||
      !/^\d{4}$/.test(operatorCode) || bundleNo.slice(8,12) !== operatorCode){
    throw Error('생산입고 묶음번호의 축종과 영업자코드를 확인하세요.');
  }
  const inputLots = new Set(inputs.map(row => normalizeLot(row.lot)));
  if(inputLots.has(bundleNo) || inputLots.has('') || inputLots.size < 2){
    throw Error('기존 번호를 이어 쓰는 작업은 제외하고, 이력번호가 다른 원육을 합친 작업을 선택하세요.');
  }
  const bundleDate = `20${bundleNo.slice(2,4)}-${bundleNo.slice(4,6)}-${bundleNo.slice(6,8)}`;
  return {bundleNo,bundleDate};
}

function check(value, pattern, label){
  const text = String(value ?? '').trim();
  if(!pattern.test(text)) throw Error(`${label}을(를) 확인하세요.`);
  return text;
}

const trace = value => check(normalizeLot(value), /^(?:\d{12}|L\d{14})$/, '이력번호 또는 묶음번호');
const business = value => check(String(value ?? '').replace(/-/g,''), /^\d{10}$/, '거래처 사업자번호');
const name = value => check(value, /^[^\r\n]{1,100}$/, '거래처 상호');
const date = value => {
  const iso = check(value, /^\d{4}-\d{2}-\d{2}$/, '신고일');
  const parsed = new Date(iso);
  if(!Number.isFinite(+parsed) || parsed.toISOString().slice(0,10) !== iso) throw Error('신고일을 확인하세요.');
  return iso.replaceAll('-','');
};
const kg = value => {
  const amount = Number(value);
  if(!Number.isFinite(amount) || amount < 0.005 || amount >= 100000) throw Error('중량을 확인하세요.');
  return amount.toFixed(2);
};

function part(row, cattle, weightField){
  const code = check(row.partCode, cattle ? /^430[1235]\d{2}$/ : /^4304\d{2}$/, '국내산 표준 부위코드');
  return {
    partCd:code,
    partNm:check(row.partName, /^[^\r\n]{1,50}$/, '부위명'),
    [weightField]:kg(row.weight)
  };
}

export function buildItem({species, kind, refNo, rows, options}){
  const cattle = species === 'cattle';
  if(!cattle && species !== 'pig') throw Error('국내산 소·돼지 자료만 등록할 수 있습니다.');
  if(!Object.hasOwn(items,kind) || !rows.length) throw Error('신고 대상을 선택하세요.');
  const row = rows[0];
  const datestr = date(kind === 'bundle' ? options.bundleDate : row.date);
  if(kind === 'bundle'){
    const lotNo = check(normalizeLot(options.bundleNo), /^L[01]\d{13}$/, '묶음번호 15자리');
    const operator = check(options.operatorCode,/^\d{4}$/,'이력제 영업자코드');
    if(!lotNo.startsWith(`L${cattle ? '0' : '1'}${datestr.slice(2)}${operator}`) || lotNo.endsWith('000')){
      throw Error('묶음번호의 축종·구성일·영업자코드·일련번호를 확인하세요.');
    }
    if(rows.some(item=>date(item.date) > datestr)) throw Error('구성일보다 늦은 거래가 포함되어 있습니다.');
    const uniqueLots = new Set(rows.map(item=>trace(item.lot)));
    if(uniqueLots.has(lotNo)) throw Error('구성 대상에 등록할 묶음번호를 포함할 수 없습니다.');
    const totalCents = rows.reduce((total, item)=>total + Math.round(Number(kg(item.weight))*100),0);
    const info = {refNo, lotNo, lotYmd:datestr, totWeight:kg(totalCents/100)};
    if(cattle){
      if(rows.some(item=>trace(item.lot).startsWith('L'))) throw Error('쇠고기 묶음 구성에는 개별 이력번호를 선택하세요.');
      if(uniqueLots.size > 20) throw Error('일반 쇠고기 묶음은 20개체까지만 등록할 수 있습니다.');
      if(new Set(rows.map(item=>String(item.partCode).slice(0,4))).size > 1) throw Error('같은 종류의 소만 묶을 수 있습니다.');
      if(options.confirmedGrade !== true) throw Error('쇠고기 묶음의 등급 조건을 확인하세요.');
      return {info, part:rows.map(item=>({cattleNo:trace(item.lot), ...part(item,true,'partWeight')}))};
    }
    if(uniqueLots.size > 30) throw Error('돼지고기 묶음은 이력번호 30개까지만 등록할 수 있습니다.');
    const members = [...new Map(rows.map(item=>{
      const no = trace(item.lot);
      const slaughter = optionalSlaughter(item.slaughterNo);
      return [`${no}|${slaughter}`, no.startsWith('L') ? {reLotNo:no} : {pigNo:no,butCheryNo:slaughter}];
    })).values()];
    return {
      info:{...info, publicYn:options.publishGrade === true ? 'Y' : 'N',
        relotYn:members.some(item=>item.reLotNo) ? 'Y' : 'N', callCd:'416001'},
      comp:members, part:rows.map(item=>part(item,false,'partWeight'))
    };
  }
  if(rows.length !== 1) throw Error('신고별 원본 거래는 한 건이어야 합니다.');
  const lot = trace(row.lot);
  const isBundle = lot.startsWith('L');
  if(isBundle && lot[1] !== (cattle ? '0' : '1')) throw Error('묶음번호의 축종을 확인하세요.');
  if(kind === 'packaging'){
    const pack = part(row,cattle,'packWeight');
    if(cattle){
      return {info:{refNo,packYmd:datestr,cattleNo:lot,...pack,
        processOrder:check(options.processOrder,/^[123]$/,'가공 차수')}};
    }
    return {info:{refNo,packYmd:datestr,pigLotNo:lot,callCd:'416001'},
      part:[pack],comp:[{pigLotNo:lot,butCheryNo:optionalSlaughter(row.slaughterNo)}]};
  }
  const prefix = kind === 'inbound' ? 'in' : 'out';
  const info = {
    refNo, [`${prefix}Ymd`]:datestr, returnYn:options.returned === true ? 'Y' : 'N',
    [`${prefix}CorpNo`]:business(options.businessNo), [`${prefix}CorpNm`]:name(options.businessName)
  };
  const wPart = part(row,cattle,`${prefix}Weight`);
  if(cattle){
    return {info:{...info,cattleLotType:isBundle ? 'L' : 'C',
      ...(isBundle ? {lotNo:lot} : {cattleNo:lot}), ...wPart,
      [`${prefix}CorpTp`]:check(options.siteType,/^077(?:001|010|020)$/,'거래처 업종')}};
  }
  return {
    info:{...info,partType:check(options.partType,/^[TP]$/,'지육·정육 구분'),
      [`${prefix}PlaceNm`]:check(options.siteType,/^5030[123]0$/,'거래처 업종'),
      ...(kind === 'inbound' ? {inTypeNm:check(options.purchaseType,/^5110[12]0$/,'매입 구분')} : {}),
      totWeight:kg(row.weight)},
    part:[{...wPart,pigLotType:isBundle ? 'L' : 'P',
      ...(isBundle ? {lotNo:lot} : {pigNo:lot,butCheryNo:optionalSlaughter(row.slaughterNo)})}]
  };
}

function optionalSlaughter(value){
  return check(value,/^\d{0,4}$/,'도체번호');
}

export function parseReceipt(xml){
  // Mtrace returns a single submission summary for the one item we send.
  const summary = /<procInfo>([\s\S]*?)<\/procInfo>/.exec(xml)?.[1] || '';
  const field = (source,key) => new RegExp(`<${key}>\\s*([A-Z0-9_]+)\\s*</${key}>`, 'i').exec(source)?.[1] || '';
  const resultCode = field(xml,'resultCode');
  const requestProc = field(summary,'requestProc');
  const normalProc = field(summary,'normalProc');
  const errorProc = field(summary,'errorProc');
  const returnCd = field(xml,'returnCd');
  const confirmed = resultCode === '00' && requestProc === '1';
  return {accepted:confirmed && normalProc === '1' && errorProc === '0',
    rejected:confirmed && normalProc === '0' && errorProc === '1', resultCode, returnCd};
}
