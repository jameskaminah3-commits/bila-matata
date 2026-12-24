// web/console/pages/team.tsx
//
// The business's people and their roles, who is taking chats, and (for
// owners) the business's secrets: names only, values are never shown again.
// With the shop book on, attendants can join by WhatsApp alone: their name,
// then a QR their phone scans (src/owner/routes.ts); no email or password.

import { useEffect, useState } from "react";
import { api, businessPath } from "../api.ts";
import { timeAgo } from "../format.ts";
import type { Me, Member, Role } from "../types.ts";
import { Button, Empty, ErrorLine, Field, Message, Modal, useAction, useLoad } from "../ui.tsx";
import { svgUri } from "./front-door.tsx";

const RANK: Record<Role, number> = { viewer: 1, agent: 2, manager: 3, owner: 4 };
type Join = { user_id: string; name: string; message: string; expires_at: string; business_number: string | null; shared_line: boolean; link: string | null; qr_svg: string | null };

const ROLE_TEXT: Record<Role, string> = {
  viewer: "Viewer: reads chats and knowledge",
  agent: "Agent: answers chats",
  manager: "Manager: settings, knowledge, people, reports",
  owner: "Owner: everything, including managers, the plan and WhatsApp",
};

export function TeamPage(props: { businessId: string; role: Role; me: Me; shopOn?: boolean }) {
  const members = useLoad(() => api<{ members: Member[] }>("GET", businessPath(props.businessId, "/members")), [props.businessId]);
  const presence = useLoad(() => api<{ people: Array<{ userId: string; available: boolean; lastSeenAt: string }> }>("GET", businessPath(props.businessId, "/presence")), [props.businessId]);
  const [adding, setAdding] = useState(false);
  const [joining, setJoining] = useState<"new" | Join | null>(null);
  const action = useAction();
  const owner = props.role === "owner";
  const availability = new Map((presence.data?.people ?? []).map((person) => [person.userId, person]));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Team</h1>
        <p className="muted">Waiting chats go first to someone who is taking chats, then to everyone after a few minutes.</p>
      </div>
      <div className="toolbar">
        {props.shopOn ? <Button kind="primary" onClick={() => setJoining("new")}>Add an attendant by WhatsApp</Button> : null}
        <Button kind={props.shopOn ? undefined : "primary"} onClick={() => setAdding(true)}>{props.shopOn ? "Add a person with email" : "Add a person"}</Button>
      </div>
      {props.shopOn ? <p className="muted small">Attendants who only keep the shop book don't need email: add their name, and they join by scanning a code with their phone.</p> : null}
      <ErrorLine error={members.error} />
      <Message message={action.message} />
      {members.data ? (
        <table className="table team-table">
          <thead><tr><th>Person</th><th>Role</th><th>Taking chats</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            {members.data.members.map((member) => {
              const seen = availability.get(member.userId);
              const canChange = owner || (member.role !== "manager" && member.role !== "owner");
              // Their WhatsApp is mine to hand out or take back when they're below me and can use it.
              const myWhatsapp = (props.shopOn || member.whatsappOnly) && RANK[member.role] >= RANK.agent && RANK[member.role] < RANK[props.role];
              return (
                <tr key={member.userId}>
                  <td>
                    <strong>{member.name}</strong>
                    <div className="muted small">{member.whatsappOnly ? "Joined by WhatsApp · no dashboard sign-in" : member.email}</div>
                    {member.whatsappLinked ? <span className="chip team-wa on">WhatsApp linked</span> : member.whatsappOnly ? <span className="chip team-wa">Not joined yet</span> : null}
                  </td>
                  <td>
                    {canChange && member.userId !== props.me.user.id && !member.whatsappOnly ? (
                      <select
                        aria-label={`${member.name}'s role`}
                        value={member.role}
                        onChange={(event) => void action.run(async () => {
                          await api("POST", businessPath(props.businessId, "/members"), { email: member.email, role: event.target.value });
                          await members.reload();
                        }, `${member.name} is now ${event.target.value}.`)}
                      >
                        {(owner ? ["viewer", "agent", "manager", "owner"] : ["viewer", "agent"]).map((role) => <option key={role} value={role}>{role}</option>)}
                      </select>
                    ) : member.role}
                  </td>
                  <td className={seen ? "team-chats" : "team-chats none"} data-label="Taking chats">{seen ? (seen.available ? "Yes" : `No · seen ${timeAgo(seen.lastSeenAt)}`) : "—"}</td>
                  <td className="row-actions">
                    {myWhatsapp && !member.whatsappLinked ? (
                      <Button small onClick={() => void action.run(async () => {
                        setJoining(await api<Join>("POST", businessPath(props.businessId, `/team/${member.userId}/whatsapp-code`)));
                      })}>Join code</Button>
                    ) : null}
                    {myWhatsapp && member.whatsappLinked ? (
                      <Button small kind="ghost" onClick={() => {
                        if (!window.confirm(`Unlink ${member.name}'s WhatsApp? Their number stops recording for this business until they join again.`)) return;
                        void action.run(async () => {
                          await api("DELETE", businessPath(props.businessId, `/team/${member.userId}/whatsapp`));
                          await members.reload();
                        }, `${member.name}'s WhatsApp was unlinked.`);
                      }}>Unlink WhatsApp</Button>
                    ) : null}
                    {canChange && member.userId !== props.me.user.id ? (
                      <Button small kind="ghost" onClick={() => {
                        if (!window.confirm(`Remove ${member.name} from this business?`)) return;
                        void action.run(async () => {
                          await api("DELETE", businessPath(props.businessId, `/members/${member.userId}`));
                          await members.reload();
                        }, `${member.name} was removed.`);
                      }}>Remove</Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {/* Keys are the studio's: only Bila Matata admins see or change them. */}
      {props.me.user.is_platform_admin ? <Secrets businessId={props.businessId} /> : null}
      {joining ? (
        <JoinByWhatsapp
          businessId={props.businessId}
          join={joining === "new" ? null : joining}
          linked={joining !== "new" && Boolean(members.data?.members.find((member) => member.userId === joining.user_id)?.whatsappLinked)}
          onIssued={async (join) => { setJoining(join); await members.reload(); }}
          onCheck={() => members.reload()}
          onClose={() => setJoining(null)}
        />
      ) : null}
      {adding ? <AddPerson businessId={props.businessId} owner={owner} onClose={() => setAdding(false)} onAdded={async (text) => { setAdding(false); action.setMessage({ kind: "success", text }); await members.reload(); }} /> : null}
    </div>
  );
}

/**
 * An attendant joins with their phone: their name here, then the QR it gives,
 * scanned with the phone's camera, opens WhatsApp with the code written to
 * the business's number; they tap Send. Watches until they've joined.
 */
function JoinByWhatsapp(props: { businessId: string; join: Join | null; linked: boolean; onIssued: (join: Join) => Promise<void>; onCheck: () => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  const action = useAction();
  const { join, linked } = props;
  // Waiting for them to send it: checked every few seconds, for up to 10 minutes while this is open.
  useEffect(() => {
    if (!join || linked) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started > 10 * 60_000) window.clearInterval(timer);
      else void props.onCheck().catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [join?.user_id, linked]);

  if (!join) {
    return (
      <Modal title="Add an attendant by WhatsApp" onClose={props.onClose}>
        <form className="form" onSubmit={(event) => { event.preventDefault(); void action.run(async () => props.onIssued(await api<Join>("POST", businessPath(props.businessId, "/team/whatsapp"), { name }))); }}>
          <p className="muted">For someone who keeps the shop book on WhatsApp: no email, password or dashboard. They record sales, the morning count and the close, and see only their own sales.</p>
          <Field label="Their name"><input value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} autoFocus placeholder="e.g. Otieno" /></Field>
          <Message message={action.message} />
          <div className="actions"><Button onClick={props.onClose}>Cancel</Button><Button kind="primary" type="submit" busy={action.busy}>Add and show the code</Button></div>
        </form>
      </Modal>
    );
  }
  const until = new Date(join.expires_at).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const invite = `${join.name}, join the shop book on WhatsApp: open ${join.link} and tap Send. Or send "${join.message}" to ${join.business_number}. Good until ${until}.`;
  return (
    <Modal title={linked ? `${join.name} has joined` : `${join.name}: join with WhatsApp`} onClose={props.onClose}>
      {linked ? (
        <div className="stack-tight">
          <p className="team-joined"><span className="shop-tick" aria-hidden="true">✓</span> {join.name}'s WhatsApp is linked.</p>
          <p className="muted">They can start now: they send MENU to {join.business_number} and tap what to do, or just write a sale. Kwa Kiswahili, watume KISWAHILI.</p>
          <div className="actions"><Button kind="primary" onClick={props.onClose}>Done</Button></div>
        </div>
      ) : (
        <div className="team-join">
          {join.qr_svg ? <img className="team-join-qr" src={svgUri(join.qr_svg)} alt={`QR code for ${join.name} to join on WhatsApp`} width={220} height={220} /> : null}
          <ol className="team-join-steps">
            <li>On <strong>{join.name}'s own phone</strong>, open the camera and point it at this code.</li>
            <li>Tap the link that appears: WhatsApp opens with the message written.</li>
            <li>Tap <strong>Send</strong>. This page shows when they've joined.</li>
          </ol>
          <p className="small">No camera? From their WhatsApp, send <code className="team-join-code">{join.message}</code> to <strong>{join.business_number}</strong>.</p>
          <div className="actions start">
            <Button small onClick={() => void navigator.clipboard.writeText(invite).then(() => setCopied(true)).catch(() => undefined)}>{copied ? "Copied: paste it in an SMS to them" : "Copy an invite to send them"}</Button>
          </div>
          <p className="muted small">Good until {until}, and only from the phone that sends it. {join.shared_line ? "For now it's Bila Matata's number, which this business uses until it has its own." : ""}</p>
        </div>
      )}
    </Modal>
  );
}

function AddPerson(props: { businessId: string; owner: boolean; onClose: () => void; onAdded: (message: string) => void }) {
  const [form, setForm] = useState({ email: "", name: "", password: "", role: "agent" as Role });
  const action = useAction();
  return (
    <Modal title="Add a person" onClose={props.onClose}>
      <form
        className="form"
        onSubmit={async (event) => {
          event.preventDefault();
          await action.run(async () => {
            const { invited } = await api<{ invited: boolean }>("POST", businessPath(props.businessId, "/members"), { ...form, password: form.password || undefined });
            const who = form.name || form.email;
            props.onAdded(invited
              ? `${who} was added as ${form.role}, and emailed a link to choose their password.`
              : form.password ? `${who} was added as ${form.role}. Give them the starting password to change after signing in.` : `${who} was added as ${form.role}.`);
          });
        }}
      >
        <Field label="Email"><input type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></Field>
        <Field label="Name" hint="Only needed for someone who doesn't have a Zaina account yet."><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label="Starting password (optional)" hint="Only for a new account. Leave it empty and they're emailed a link to choose their own; or give 10+ characters, letters with numbers or symbols, for them to change after signing in.">
          <input type="password" autoComplete="new-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} />
        </Field>
        <Field label="Role">
          <select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as Role })}>
            {(props.owner ? (["viewer", "agent", "manager", "owner"] as Role[]) : (["viewer", "agent"] as Role[])).map((role) => <option key={role} value={role}>{ROLE_TEXT[role]}</option>)}
          </select>
        </Field>
        <Message message={action.message} />
        <div className="actions"><Button onClick={props.onClose}>Cancel</Button><Button kind="primary" type="submit" busy={action.busy}>Add</Button></div>
      </form>
    </Modal>
  );
}

function Secrets(props: { businessId: string }) {
  const secrets = useLoad(() => api<{ secrets: Array<{ name: string; updatedAt: string }> }>("GET", businessPath(props.businessId, "/secrets")), [props.businessId]);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const action = useAction();
  return (
    <section className="card">
      <h2>Secrets <span className="chip">Bila Matata only</span></h2>
      <p className="muted">Keys for systems Zaina uses for this business (for example its own model key, <code>gemini_api_key</code>). Stored encrypted; nobody can read them back. The WhatsApp token is managed in Settings → WhatsApp.</p>
      <ErrorLine error={secrets.error} />
      {secrets.data && secrets.data.secrets.length === 0 ? <Empty title="No secrets stored" /> : null}
      {secrets.data && secrets.data.secrets.length > 0 ? (
        <ul className="plain-list">
          {secrets.data.secrets.map((secret) => (
            <li key={secret.name}>
              <code>{secret.name}</code> <span className="muted small">set {timeAgo(secret.updatedAt)}</span>
              <Button small kind="ghost" onClick={() => {
                if (!window.confirm(`Delete the secret ${secret.name}?`)) return;
                void action.run(async () => {
                  await api("DELETE", businessPath(props.businessId, `/secrets/${encodeURIComponent(secret.name)}`));
                  await secrets.reload();
                }, `Deleted ${secret.name}.`);
              }}>Delete</Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="form-row"
        onSubmit={async (event) => {
          event.preventDefault();
          await action.run(async () => {
            await api("PUT", businessPath(props.businessId, `/secrets/${encodeURIComponent(name)}`), { value });
            setValue("");
            await secrets.reload();
          }, `Saved ${name}.`);
        }}
      >
        <Field label="Name"><input required pattern="[a-z][a-z0-9_]{1,62}" placeholder="gemini_api_key" value={name} onChange={(event) => setName(event.target.value.trim())} /></Field>
        <Field label="Value"><input required type="password" autoComplete="off" value={value} onChange={(event) => setValue(event.target.value)} /></Field>
        <div className="actions"><Button type="submit" busy={action.busy}>Save secret</Button></div>
      </form>
      <Message message={action.message} />
    </section>
  );
}
