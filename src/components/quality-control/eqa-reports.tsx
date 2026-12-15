"use client";
import {useRouter} from "next/navigation";
import {NativeReports} from "../p5/native-reports";

/** EQA specimens with no report yet. When a run finishes, the registry above is read again so the new PDF shows at once. */
export function EqaReports(){
 const router=useRouter();
 return <NativeReports canImport={false} scope="EQA" onReported={()=>router.refresh()}/>;
}
