import {formatBe} from '../domain/thai-date';

// ฉลากกล่อง (Owner 2026-12-03): not tied to any item or lot. "จำนวนทั้งหมด" N prints halves 1/N … N/N on the same 50 × 20 mm
// sticker split in two as the LN Halos tube label, each with "วันที่รับ" (the chosen day, today by default). Nothing is stored.
export const BOX_LABEL_MAX=200;
export const isBoxLabelTotal=(total:number)=>Number.isInteger(total)&&total>=1&&total<=BOX_LABEL_MAX;
// Owner 2026-12-14: the person chooses "วันที่รับ" (today by default); any real calendar day.
export const isBoxLabelDate=(day:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;const d=new Date(`${day}T00:00:00Z`);return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===day;};

export function buildBoxLabelsHtml(total:number,printIsoDate:string){
 if(!isBoxLabelTotal(total))throw new Error('STOCK_BOX_LABEL_TOTAL_INVALID');
 if(!isBoxLabelDate(printIsoDate))throw new Error('STOCK_BOX_LABEL_DATE_INVALID');
 const date=formatBe(printIsoDate);
 const half=(n:number,side:'left'|'right')=>`<div class="half ${side}">${n<=total?`<div class="count">${n}/${total}</div><div class="date">วันที่รับ: ${date}</div>`:''}</div><!--/half-->`;
 const body=Array.from({length:Math.ceil(total/2)},(_,i)=>`<div class="sticker">${half(2*i+1,'left')}${half(2*i+2,'right')}</div>`).join('');
 return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><style>
  @page { size: 50mm 20mm; margin: 0; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Leelawadee UI', Tahoma, sans-serif; color: #000; }
  .sticker { width: 50mm; height: 20mm; display: flex; page-break-after: always; overflow: hidden; }
  .sticker:last-child { page-break-after: auto; }
  .half { width: 25mm; height: 20mm; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1.5mm; padding: 1.2mm 1mm 1.2mm 2.5mm; overflow: hidden; }
  .right { border-left: 0.5px dashed #555; }
  /* From 100 boxes "188/200" is 23 mm at 17 pt, wider than a half; 14 pt keeps it at 19 mm. */
  .count { font-size: ${total<100?17:14}pt; font-weight: 700; line-height: 1; white-space: nowrap; }
  .date { font-size: 6pt; font-weight: 700; line-height: 1.2; white-space: nowrap; }
 </style></head><body>${body}</body></html>`;
}
