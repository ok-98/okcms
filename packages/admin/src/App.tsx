import type { Schema } from "@okcms/core";
import { useCallback, useEffect, useState } from "react";
import { Members } from "./Account.tsx";
import { ApiError, account, api, BASE, type Me, type SiteInfo } from "./api.ts";
import { EntryEditor } from "./EntryEditor.tsx";
import { EntryList } from "./EntryList.tsx";
import { MediaPage } from "./Media.tsx";
import { href, useRoute } from "./router.ts";
import { SchemaBuilder } from "./SchemaBuilder.tsx";

export interface FileChange {
  path: string;
  at: number;
}

/** Paths changed on disk (local dev), pushed by the server. */
function useFileChanges(onChange: (path: string) => void) {
  useEffect(() => {
    const es = new EventSource(`${BASE}/events`);
    es.addEventListener("change", (e) => onChange((e as MessageEvent).data));
    return () => es.close();
  }, [onChange]);
}

type SchemaState = { status: "loading" } | { status: "ok"; schema: Schema } | { status: "missing" } | { status: "invalid"; message: string };

export interface Hosted {
  me: Me;
  site: SiteInfo;
  switchSite(id: string): void;
}

/** `hosted` is set when signed in online; without it this is okcms dev on one machine. */
export function App({ hosted }: { hosted?: Hosted }) {
  const isAdmin = !hosted || hosted.site.role === "admin";
  const route = useRoute();
  const [state, setState] = useState<SchemaState>({ status: "loading" });
  const [changed, setChanged] = useState<FileChange>();

  const loadSchema = useCallback(
    () =>
      api.schema().then(
        (schema) => setState({ status: "ok", schema }),
        (e: ApiError) => setState(e.status === 404 ? { status: "missing" } : { status: "invalid", message: e.message }),
      ),
    [],
  );
  useEffect(() => void loadSchema(), [loadSchema]);
  useFileChanges(
    useCallback(
      (path: string) => {
        if (path === ".okcms/schema.json") void loadSchema();
        setChanged({ path, at: Date.now() });
      },
      [loadSchema],
    ),
  );

  const schema = state.status === "ok" ? state.schema : undefined;
  const active = route.view === "collection" || route.view === "entry" ? route.collection : undefined;

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Site">
        <a className="wordmark" href="#/">
          okcms
        </a>
        {schema &&
          Object.entries(schema.collections).map(([name, c]) => (
            <a key={name} href={href("c", name, c.kind === "singleton" ? "_" : undefined)} aria-current={name === active ? "page" : undefined}>
              {c.label ?? name}
            </a>
          ))}
        {schema && Object.keys(schema.media).length > 0 && (
          <>
            <span className="sidebar-label">Media</span>
            {Object.keys(schema.media).map((name) => (
              <a key={name} href={href("media", name)} aria-current={route.view === "media" && route.library === name ? "page" : undefined}>
                {name}
              </a>
            ))}
          </>
        )}
        <div className="sidebar-foot">
          {isAdmin && (
            <a href="#/schema" aria-current={route.view === "schema" ? "page" : undefined}>
              Content model
            </a>
          )}
          {hosted && isAdmin && (
            <a href="#/members" aria-current={route.view === "members" ? "page" : undefined}>
              People
            </a>
          )}
          {hosted && <Account hosted={hosted} />}
        </div>
      </nav>

      <main className="main">
        {route.view === "members" && hosted && isAdmin ? (
          <Members me={hosted.me} />
        ) : route.view === "schema" && isAdmin ? (
          <SchemaBuilder selected={route.collection} onSaved={loadSchema} />
        ) : state.status === "loading" ? (
          <p className="quiet">Loading…</p>
        ) : state.status === "missing" ? (
          <Empty title="This site has no content model yet" action={isAdmin && <a className="button primary" href="#/schema">Set up content model</a>}>
            The content model says which kinds of content the site has (posts, pages, settings) and which fields they use. It is saved as .okcms/schema.json in your repository.
          </Empty>
        ) : state.status === "invalid" ? (
          <Empty title="The content model has errors" action={isAdmin && <a className="button primary" href="#/schema">Fix in content model</a>}>
            {state.message}
          </Empty>
        ) : route.view === "media" ? (
          state.schema.media[route.library] ? (
            <MediaPage key={route.library} name={route.library} readOnly={hosted?.site.role === "reviewer"} />
          ) : (
            <Empty title={`There is no media library called “${route.library}”`} action={<a href="#/">Back to overview</a>} />
          )
        ) : route.view !== "collection" && route.view !== "entry" ? (
          <Home schema={state.schema} isAdmin={isAdmin} />
        ) : (
          <CollectionRoute schema={state.schema} route={route} changed={changed} canDelete={hosted?.site.role !== "reviewer"} />
        )}
      </main>
    </div>
  );
}

function CollectionRoute({ schema, route, changed, canDelete }: { schema: Schema; route: { collection: string; entry?: string; locale?: string }; changed?: FileChange; canDelete: boolean }) {
  const collection = schema.collections[route.collection];
  if (!collection) return <Empty title={`There is no collection called “${route.collection}”`} action={<a href="#/">Back to overview</a>} />;
  if (!route.entry) return <EntryList key={route.collection} name={route.collection} collection={collection} changed={changed} />;
  return (
    <EntryEditor
      key={`${route.collection}/${route.entry}`}
      schema={schema}
      name={route.collection}
      collection={collection}
      entry={route.entry}
      locale={route.locale && schema.locales.available.includes(route.locale) ? route.locale : schema.locales.default}
      changed={changed}
      canDelete={canDelete}
    />
  );
}

function Home({ schema, isAdmin }: { schema: Schema; isAdmin: boolean }) {
  const entries = Object.entries(schema.collections);
  if (!entries.length) return <Empty title="No collections yet" action={isAdmin && <a className="button primary" href="#/schema">Add a collection</a>} />;
  return (
    <div className="page">
      <h1 className="page-title">What do you want to edit?</h1>
      <ul className="overview">
        {entries.map(([name, c]) => (
          <li key={name}>
            <a href={href("c", name, c.kind === "singleton" ? "_" : undefined)}>{c.label ?? name}</a>
            <span className="quiet">{c.kind === "singleton" ? c.path : `${c.path}/`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Account({ hosted }: { hosted: Hosted }) {
  const { me, site, switchSite } = hosted;
  const signOut = async () => {
    await account.logout();
    location.reload();
  };
  return (
    <div className="account">
      {me.sites.length > 1 ? (
        <select aria-label="Site" value={site.id} onChange={(e) => switchSite(e.target.value)}>
          {me.sites.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      ) : (
        <span className="account-site" title={`${site.owner}/${site.repo}`}>{site.name}</span>
      )}
      <span className="quiet account-user" title={me.user.email}>{me.user.name ?? me.user.email}</span>
      {site.role === "admin" && <a href="/github/install">Connect another repository</a>}
      <button className="link" onClick={signOut}>Sign out</button>
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="page empty">
      <h1 className="page-title">{title}</h1>
      {children && <p className="lede">{children}</p>}
      {action}
    </div>
  );
}
