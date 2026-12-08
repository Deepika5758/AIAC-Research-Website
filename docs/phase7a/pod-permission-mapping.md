# Phase 7A — Role & Pod Permission Mapping (`person_pods` Analysis)

**Document Type:** Evidence-Based Mapping Proposal  
**Confirmed Policy Baseline:** [rbac-permission-matrix.md](file:///c:/Users/harsh/OneDrive/Desktop/AIAC-WEBSITE-main_updated_ui/AIAC-WEBSITE-main/docs/rbac-permission-matrix.md)  
**Strict Rules:** Existing `person_pods.assignment_role` constraints (`'oversight'`, `'council_liaison'`, `'pod_anchor'`, `'researcher'`) remain unchanged; pod assignments never automatically grant application RBAC roles.

---

## 1. Strict Separation of Three Concepts

| Concept | Authoritative Location | Purpose | Grants RBAC Privileges? |
| :--- | :--- | :--- | :--- |
| **1. Global Application Role** | `public.account_roles.role` (`admin`, `faculty`, `pod_lead`, `scholar`, `student`) | Defines **which tier of system operations** an active account is authorized to perform. | **Yes** (subject to `account_status = 'active'` and pod scoping). |
| **2. Pod-Level Assignment** | `public.person_pods.assignment_role` (`oversight`, `council_liaison`, `pod_anchor`, `researcher`) linked via `user_accounts.person_id` | Records which `pod_id`(s) a directory person is attached to and their lab attachment type. | **No.** Supplies pod scope *only* when paired with a matching active `account_roles.role`. |
| **3. Directory Designation** | `public.person_roles.role_type` (`leadership`, `council_lead`, `pod_anchor`, `researcher`) & `role_title` | Public showcase titles displayed on `people.html`. | **No.** Purely public presentation metadata. |

---

## 2. Observed Evidence in Repository (Not Proof of Live Business Intent)

### Schema Evidence (`backend/migrations/001_initial_schema.sql`, Lines 158–166)
- `person_pods` references `public.people(id)` and `public.pods(id)` with composite PK `(person_id, pod_id, assignment_role)` and constraint:
  `CHECK (assignment_role IN ('oversight', 'council_liaison', 'pod_anchor', 'researcher'))`
- `councils` (Lines 172–186) references `lead_person_id → people(id)` and `primary_pod_id → pods(id)`.

### Static Directory Data Evidence (`assets/js/people-data.js`)
- `leadership` (Lines 9–42): includes `"Faculty Oversight / Academic Director"` (`assignedPod: "All Pods"`) and two `"Industry Advisory Tier"` mentors (`assignedPod: "Infrastructure & Systems Track"`, `"Agentic Systems & Core Frameworks"`).
- `councils` (Lines 45–83): 4 Cross-Pod Councils whose leads are explicitly labeled **`(Student Lead)`** (`role: "Council Lead"`), each linked to a pod (`"Pod 06 & Cross-Lab"`, etc.).
- `podAnchors` (Lines 85–141): 6 `"Pod Anchor (Senior Student Leads)"` mapped 1:1 to `pod-01..pod-06`.
- `researchers` (Lines 143–241): 12 `"Student Researcher"` entries mapped to `pod-01..pod-06`.

**Evidence Limitation:** Static frontend showcase data (`people-data.js`) and `001_initial_schema.sql` suggest naming similarities, **not** proven live operational semantics, and live `person_pods` rows on `AIAC-Research-Lab-Dev` have not been inspected.

---

## 3. Proposed Role ↔ Pod-Assignment Mapping *(All Scoped Mappings PENDING CONFIRMATION)*

No mapping between `account_roles.role` and `person_pods.assignment_role` is assumed automatically. Every proposed mapping below is **PENDING CONFIRMATION** from Member 1 and the team after reviewing live `person_pods` records:

| `account_roles.role` | Candidate `person_pods.assignment_role` Scope | Evidence & Ambiguity | Status |
| :--- | :--- | :--- | :--- |
| **`admin`** | None required (global scope) | Phase 5 Decisions grant `admin` institution-wide authority regardless of pod assignment. | **Confirmed by Phase 5** |
| **`faculty`** | Candidate: `'oversight'` *(NOT automatically assumed)* | `people-data.js` uses `"Faculty Oversight"` for academic oversight, **but** also places non-faculty Industry Advisors under `"Faculty & Advisory"`. Whether `faculty` uses `'oversight'` exclusively, `'council_liaison'`, or a dedicated pod-assignment check is unconfirmed. Also unresolved how a Faculty Director overseeing `"All Pods"` is represented in `person_pods` (6 rows vs. 0 rows). | **PENDING CONFIRMATION** |
| **`pod_lead`** | Candidate: `'pod_anchor'` *(NOT automatically assumed)* | `people-data.js` pairs 6 `"Pod Anchor"` student leads 1:1 with `pod-01..pod-06`. However, `'council_liaison'` also appears to involve `(Student Lead)` council leads in `people-data.js`. Until confirmed, `'pod_anchor'` is only a candidate mapping, and `'council_liaison'` remains unresolved. | **PENDING CONFIRMATION** |
| **`scholar`** | Candidate: `'researcher'` *(NOT automatically assumed)* | `people-data.js` lists squad members as `"Student Researcher"` under `pod-01..pod-06`. Whether `scholar` scope checks `'researcher'` (or any row in `person_pods`) must be confirmed against live Dev records. | **PENDING CONFIRMATION** |
| **`student`** | None | Phase 5 restricts `student` to public views and own profile/application only. | **Confirmed by Phase 5** |

### Required Dual-Check Rule (Once Mappings Are Confirmed)
Even after confirmation, FastAPI must enforce **both**:
1. `account_roles.role` permits the action category (`faculty`, `pod_lead`, `scholar`), **AND**
2. `user_accounts.person_id` holds the confirmed `person_pods.assignment_role` for the **specific target `pod_id`**.

Fail-closed behavior: if a `faculty` or `pod_lead` account has `person_id = NULL` or zero matching `person_pods` rows, pod-scoped queries return empty sets and pod-scoped mutations return `403 Forbidden`.

---

## 4. Proposed Global Role × Module Permission Matrix (Aligned With Phase 5)

*(Pending confirmation of exact `person_pods.assignment_role` scope values in Section 3.)*

| Role | Pod Scope Basis | Dashboard | Users (`/admin/users`) | Applications | Research Pods | Projects | Outputs | People / Profile / Settings |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`admin`** | Institution-wide | Full overview | Full view, create, edit, role assign, status change (no self/last-admin disable; no hard delete) | View all, review, **final approve / reject / archive** | Full CRUD across all pods | Full CRUD + approve `Proposed` → `Active` | Full CRUD + publish + archive | Manage `people`; edit own `profile`; permitted `settings` |
| **`faculty`** | Assigned pods *(mapping PENDING CONFIRMATION)* | Scoped to assigned pods | **Read-only scoped** to users in assigned pods & relevant applicants; no mutations | View relevant applications + add evaluation notes/recommendations (`POST .../review`); **no final approval** | View & update permitted research info on **assigned pods only**; no create/delete | Supervise, create/edit & approve `Proposed` → `Active` in **assigned pods only** | Review drafts & approve/publish within **assigned pods only** | Read `people`; edit own `profile`; **no `settings`** |
| **`pod_lead`** | Assigned pod *(mapping PENDING CONFIRMATION)* | Scoped to assigned pod | **Denied** on `/admin/users` (pod members via pod/people views) | View applications selecting assigned pod + technical review notes; **no approval/role assign** | Update permitted milestones & resources on **assigned pod only**; no create/delete | Create `Proposed` proposals & edit updates in **assigned pod only**; **cannot self-approve** | Submit pod drafts & review scholar drafts in **assigned pod only**; **cannot publish** | Read `people` + pod roster; edit own `profile`; **no `settings`** |
| **`scholar`** | Assigned pod *(mapping PENDING CONFIRMATION)* | Personal + assigned pod summary | **Denied** | View/submit **own** applications only | View assigned pod workspace + public pods | View assigned projects & submit deliverables | View published/pod outputs; submit & edit **own drafts before approval** | Read `people`; edit own `profile`; **no `settings`** |
| **`student`** | None | **Denied** | **Denied** | Submit permitted intake & view **own** status only | Public pods only | Public projects only | Published outputs only | Read `people`; edit own `profile`; **no `settings`** |

---

## 5. Unresolved Questions Requiring Member 1 Approval

1. Confirm exact live `person_pods.assignment_role` values used in `AIAC-Research-Lab-Dev` and confirm which values map to `faculty` scope (`oversight` vs. `council_liaison`), `pod_lead` scope (`pod_anchor` vs. `council_liaison`), and `scholar` scope (`researcher`).
2. Confirm how a Faculty Director with `"All Pods"` responsibility is stored in `person_pods` (explicit rows per pod vs. distinct handling).
3. Confirm whether `'council_liaison'` grants cross-pod read/review scope or is strictly a directory/council link without extra RBAC privileges.
