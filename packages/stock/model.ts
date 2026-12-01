import {z} from 'zod';
import {uuid} from '../lab/core';
import {isoDate} from '../domain/thai-date';

// Request shapes of the stock API (Stock-BM validated the same fields in its route handlers).
const text=(max:number)=>z.string().max(max).transform(v=>v.trim()).refine(v=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v),'TEXT_INVALID');
const optionalText=(max:number)=>text(max).nullish().transform(v=>v?v:null);
const quantity=z.number().finite().positive().max(1e9);
const ids=z.array(uuid).max(200);

export const categoryInput=z.strictObject({name:text(120).pipe(z.string().min(1))});
export const categoryUpdate=z.strictObject({name:text(120).pipe(z.string().min(1)).optional(),isActive:z.boolean().optional()});

export const locationInput=z.strictObject({code:text(40).pipe(z.string().min(1)).transform(v=>v.toUpperCase()),name:text(200).pipe(z.string().min(1)),storageCondition:optionalText(200)});
export const locationUpdate=z.strictObject({code:text(40).pipe(z.string().min(1)).transform(v=>v.toUpperCase()).optional(),name:text(200).pipe(z.string().min(1)).optional(),
 storageCondition:optionalText(200).optional(),isActive:z.boolean().optional()});

const itemFields={
 itemCode:text(60).pipe(z.string().min(1)),name:text(300).pipe(z.string().min(1)),categoryId:uuid,unit:text(40).pipe(z.string().min(1)),
 minimumStock:z.number().finite().min(0).max(1e9),expiryWarningDays:z.number().int().min(0).max(3650),defaultIssueQty:quantity.nullish().transform(v=>v??null),
 storageCondition:optionalText(200),catalogNo:optionalText(120),manufacturer:optionalText(200),
 locationIds:ids.optional(),vendorIds:ids.optional(),trackLot:z.boolean(),trackExpiry:z.boolean(),
};
export const itemInput=z.strictObject(itemFields);
export const itemUpdate=z.strictObject({...Object.fromEntries(Object.entries(itemFields).map(([k,v])=>[k,v.optional()])) as {[K in keyof typeof itemFields]:z.ZodOptional<(typeof itemFields)[K]>},isActive:z.boolean().optional()});

export const vendorInput=z.strictObject({
 name:text(200).pipe(z.string().min(1)),legalName:optionalText(300),taxId:optionalText(13).refine(v=>v===null||/^[0-9]{13}$/.test(v),'VENDOR_TAX_ID_INVALID'),
 taxBranchCode:optionalText(5).refine(v=>v===null||/^[0-9]{5}$/.test(v),'VENDOR_TAX_BRANCH_INVALID'),address:optionalText(500),contactPerson:optionalText(200),
 phone:optionalText(100),email:optionalText(200).refine(v=>v===null||v.includes('@'),'VENDOR_EMAIL_INVALID'),note:optionalText(1000),
});
export const vendorUpdate=vendorInput.partial().extend({expectedUpdatedAt:z.string().min(1)});
export const vendorActive=z.strictObject({isActive:z.boolean(),note:optionalText(500)});

export const receiveInput=z.strictObject({itemId:uuid,lotNumber:optionalText(120),expiryDate:isoDate.nullish().transform(v=>v??null),quantity,locationId:uuid,reference:optionalText(200),note:optionalText(1000)});
export const issueInput=z.strictObject({lotId:uuid,locationId:uuid,quantity,purpose:optionalText(200),reference:optionalText(200),note:optionalText(1000),overrideReason:optionalText(500),expiredConfirmed:z.boolean().default(false)});
export const moveInput=z.strictObject({lotId:uuid,fromLocationId:uuid,toLocationId:uuid,quantity,reference:optionalText(200),note:optionalText(1000)});
export const adjustInput=z.strictObject({lotId:uuid,locationId:uuid,quantity:z.number().finite().max(1e9).min(-1e9),reference:optionalText(200),note:text(1000).pipe(z.string().min(1))});
export const reverseInput=z.strictObject({reason:text(1000).pipe(z.string().min(1))});
export const lotUpdate=z.strictObject({lotNumber:text(120).pipe(z.string().min(1)),expiryDate:isoDate.nullish().transform(v=>v??null),reason:text(500).pipe(z.string().min(1))});
export const discardInput=z.strictObject({note:optionalText(1000)});
