import {it,expect} from 'vitest';
import {eqaRegisterMessage,EQA_LN_FORMAT_MESSAGE} from '../../src/components/quality-control/eqa-register-messages';

it('a field-format refusal on the LN says the LN must be 10 digits; other refusals keep their own text',()=>{
 expect(eqaRegisterMessage('VALIDATION_ERROR',[{path:'ln',message:'LN_FORMAT_INVALID'}])).toBe(EQA_LN_FORMAT_MESSAGE);
 expect(EQA_LN_FORMAT_MESSAGE).toContain('10 หลัก');
 expect(eqaRegisterMessage('VALIDATION_ERROR',[{path:'hn',message:'Invalid input'}])).toBeNull();   // another field: the generic text
 expect(eqaRegisterMessage('VALIDATION_ERROR')).toBeNull();
 expect(eqaRegisterMessage('EQA_LN_HALOS_IN_USE')).toBe('LN Halos นี้ถูกใช้แล้ว');
 expect(eqaRegisterMessage('SOMETHING_ELSE')).toBeNull();
});
