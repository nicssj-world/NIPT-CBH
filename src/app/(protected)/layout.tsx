/* eslint-disable @next/next/no-img-element -- static brand assets; next/image injects an inline style attribute that the CSP (style-src nonce) blocks */
import {redirect} from "next/navigation";
import {currentUser} from "../../server/http";
import {authorize} from "../../../packages/security/policy";
import {operationalDataEnabled} from '../../../packages/security/runtime';
import {AppFrame} from "../../components/app-frame";
import {OwnProfile} from "../../components/own-profile";
import {Navigation,LogoutButton} from "../../components/navigation";
import {readActiveSettings} from '../../../packages/settings/service';
import {SETTINGS} from '../../../packages/settings/catalog';
import {pool} from '../../../packages/db/connection';
export default async function ProtectedLayout({children}:{children:React.ReactNode}){
 const user=await currentUser();if(!user)redirect("/login");
 if(user.mustChangePassword)redirect('/password');
 const active=await readActiveSettings(pool());const identity=SETTINGS.general.schema.parse(active.general??SETTINGS.general.default);
 const cases=user.roles.some(r=>["LAB_STAFF","LAB_CERTIFIER","ANC_NURSE","ANC_SUPERVISOR","APP_ADMIN"].includes(r));
 const ancHasRole=user.roles.some(r=>["ANC_NURSE","ANC_SUPERVISOR"].includes(r));
 const ancWorkspace=ancHasRole&&user.roles.every(r=>["ANC_NURSE","ANC_SUPERVISOR"].includes(r));
 const navigationProps={operational:operationalDataEnabled(),canSeeHealth:authorize(user,"health.read",{},"read"),canSeeCases:cases,canSeeSettings:authorize(user,"settings.read",{},"read"),canSeeInbound:authorize(user,"his.scan",{},"read"),canSeeLab:authorize(user,"worksheet.read",{},"read"),canSeePhotos:authorize(user,"photo.read",{},"read"),canSeeResults:authorize(user,"result.review",{},"read"),canSeeNhso:authorize(user,"nhso.entry",{},"read"),canSeeConfirm:authorize(user,"confirm.read",{},"read"),canSeeStock:authorize(user,"stock.read",{},"read"),canSeeDestruction:authorize(user,"destruction.read",{},"read"),canSeeHistorical:authorize(user,"history.draft",{},"write")||authorize(user,"history.promote",{},"approve"),canSeeAncStats:user.roles.some(r=>["ANC_NURSE","ANC_SUPERVISOR","APP_ADMIN"].includes(r)),canSeeDoctors:user.roles.some(r=>["ANC_NURSE","ANC_SUPERVISOR","LAB_STAFF","LAB_CERTIFIER","APP_ADMIN","CLINICAL_APPROVER"].includes(r))};
 const profile=(await pool().query<{display_name:string;username:string}>("SELECT display_name,username FROM app_user WHERE id=$1 AND enabled=true",[user.id])).rows[0];
 const userName=profile?.display_name?.trim()||profile?.username||"บัญชีผู้ใช้";
 return <AppFrame ancWorkspace={ancWorkspace} ancUserName={userName} ancNavigation={<Navigation {...navigationProps} mode="anc" showOverview={ancHasRole} className="anc-navigation" label="เมนู ANC"/>} sidebar={<><div className="brand-lockup"><img src="/brand/ui-logo.png" width="48" height="48" alt=""/><div><div className="brand">{identity.systemName}</div><small>PRENATAL DNA CARE</small></div></div><p className="nav-caption">พื้นที่ทำงาน</p><Navigation {...navigationProps}/><div className="session"><OwnProfile variant="sidebar" name={userName} roleLabel={user.roles.join(" · ")}/><LogoutButton/></div></>}><main id="main-content" className="workspace">{children}</main></AppFrame>;
}
