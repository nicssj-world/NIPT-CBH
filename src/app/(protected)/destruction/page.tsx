import {redirect} from "next/navigation";
import {currentUser} from "../../../server/http";
import {authorize} from "../../../../packages/security/policy";
import {DestructionConsole} from "../../../components/destruction/destruction-console";

/** บันทึกการทำลาย (Owner 2026-12-03): LAB_STAFF (and APP_ADMIN) record destroyed primary tubes; the auditor reads. */
export default async function DestructionPage(){
 const user=(await currentUser())!;if(!authorize(user,"destruction.read",{},"read"))redirect("/");
 return <DestructionConsole canWrite={authorize(user,"destruction.write",{},"write")}/>;
}
