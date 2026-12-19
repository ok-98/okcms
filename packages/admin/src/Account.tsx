import { useEffect, useState } from "react";
import { account, ApiError, type Me, type Member, type Role, selectSite } from "./api.ts";
import { App, Empty } from "./App.tsx";

const SITE_KEY = "okcms.site";

/** Decides between okcms dev (no accounts), the sign-in screen and a signed-in site. */
export function Root() {
  const [me, setMe] = useState<Me | null | "local" | "loading">("loading");
  const [error, setError] = useState<string>();
  useEffect(() => void account.me().then(setMe, (e: Error) => setError(e.message)), []);

  if (error) return <Empty title="okcms could not load">{error}</Empty>;
  if (me === "loading") return null;
  if (me === "local") return <App />;
  if (me === null) return <SignIn />;

  // GitHub setup lands on #/site/<id>; afterwards the choice is remembered in this browser.
  const fromSetup = /^#\/site\/([^/]+)/.exec(location.hash)?.[1];
  if (fromSetup) {
    localStorage.setItem(SITE_KEY, decodeURIComponent(fromSetup));
    history.replaceState(null, "", "#/");
  }
  const site = me.sites.find((s) => s.id === localStorage.getItem(SITE_KEY)) ?? me.sites[0];
  if (!site) {
    return (
      <Empty title="You have no sites yet" action={<a className="button primary" href="/github/install">Connect a GitHub repository</a>}>
        Signed in as {me.user.email}. Connect the repository of a site to edit it here, or ask the person who manages your site to invite you.
      </Empty>
    );
  }
  selectSite(site.id);
  const switchSite = (id: string) => {
    localStorage.setItem(SITE_KEY, id);
    location.hash = "#/";
    location.reload();
  };
  return <App key={site.id} hosted={{ me, site, switchSite }} />;
}

function SignIn() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(undefined);
    try {
      await account.login(email);
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 422 ? "Enter a valid email address." : (err as Error).message);
    }
  };
  return (
    <div className="signin">
      <p className="wordmark">okcms</p>
      {sent ? (
        <>
          <h1 className="page-title">Check your email</h1>
          <p className="lede">
            If {email} has access to a site, a sign-in link is on its way. The link works once, for 15 minutes.
          </p>
          <button onClick={() => setSent(false)}>Use another address</button>
        </>
      ) : (
        <form onSubmit={submit}>
          <h1 className="page-title">Sign in</h1>
          <p className="lede">We email you a link. No password needed.</p>
          <label className="field-label" htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          {error && <p className="field-error">{error}</p>}
          <button className="primary" type="submit">Email me a sign-in link</button>
          <a className="button" href="/github/login">Sign in with GitHub</a>
          <p className="quiet signin-dev">
            Setting up a site? <a href="/github/install">Connect a GitHub repository</a>
          </p>
        </form>
      )}
    </div>
  );
}

const ROLES: Record<Role, string> = {
  admin: "Admin: edits content, content model and people",
  editor: "Editor: edits content",
  reviewer: "Reviewer: reads only",
};

export function Members({ me }: { me: Me }) {
  const [members, setMembers] = useState<Member[]>();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [message, setMessage] = useState<{ error?: boolean; text: string }>();
  const load = () => account.members().then(setMembers, (e: Error) => setMessage({ error: true, text: e.message }));
  useEffect(() => void load(), []);

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await account.invite(email, role);
      setMessage({ text: res.invited ? `Invited ${res.email}. They got an email with a sign-in link.` : `${res.email} is now ${res.role}.` });
      setEmail("");
      void load();
    } catch (err) {
      setMessage({ error: true, text: err instanceof ApiError && err.status === 422 ? "Enter a valid email address." : (err as Error).message });
    }
  };
  const remove = async (m: Member) => {
    if (!confirm(`Remove ${m.email} from this site?`)) return;
    try {
      await account.remove(m.id);
      void load();
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    }
  };

  return (
    <div className="page">
      <h1 className="page-title">People</h1>
      <p className="lede">People you invite sign in with their email address. They do not need a GitHub account.</p>
      <form className="invite" onSubmit={invite}>
        <input type="email" required placeholder="name@example.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {(Object.keys(ROLES) as Role[]).map((r) => (
            <option key={r} value={r}>{ROLES[r]}</option>
          ))}
        </select>
        <button className="primary" type="submit">Invite</button>
      </form>
      {message && <p className={message.error ? "field-error" : "quiet"} role="status">{message.text}</p>}
      <ul className="members">
        {members?.map((m) => (
          <li key={m.id}>
            <span>{m.name ? `${m.name} · ${m.email}` : m.email}{m.id === me.user.id && " (you)"}</span>
            <span className="quiet">{ROLES[m.role].split(":")[0]}</span>
            <button onClick={() => remove(m)}>Remove</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
