// Temporary migration helper for Jarvis. Never serve dumps or credentials over HTTP.
"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const mode = process.env.JARVIS_MIGRATION_MODE;
const bin = "/usr/libexec/postgresql17";
const ident = s => '"' + s.replace(/"/g, '""') + '"';
function connection(raw, target) {
  if (!raw) throw Error("Missing database environment variable");
  const u = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(u.protocol) || !u.hostname || !u.username || !u.password || u.pathname.length < 2) throw Error("Invalid database configuration");
  if (target && (!u.hostname.endsWith(".pooler.supabase.com") || (u.port || "5432") !== "5432")) throw Error("Expected Supabase session pooler on port 5432");
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME || "/tmp",
    LANG: "C",
    PGHOST: u.hostname, PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    PGSSLMODE: "require", PGGSSENCMODE: "disable", PGCONNECT_TIMEOUT: "15",
    PGAPPNAME: "jarvis-migration"
  };
}
function run(tool, args, env, stage) {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(bin, tool), args, {env, stdio:["ignore","pipe","pipe"]});
    let out = "", err = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 240000);
    child.stdout.on("data", b => { if(out.length < 8*1024*1024) out += b; });
    child.stderr.on("data", b => { if(err.length < 65536) err += b; });
    child.on("error", () => {clearTimeout(timer);reject(Error(stage + " could not start"));});
    child.on("close", code => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) return resolve(out.trim());
      // Only emit a diagnostic category, never SQL, table contents, URLs, or raw stderr.
      const reason = timedOut ? "timeout" : /password authentication failed/i.test(err) ? "authentication failed" :
        /SSL|TLS|certificate/i.test(err) ? "TLS connection failed" :
        /already exists/i.test(err) ? "object already exists" :
        /permission denied|must be owner/i.test(err) ? "permissions error" :
        /version mismatch|server version/i.test(err) ? "version mismatch" : "command failed";
      reject(Error(stage + ": " + reason + " (exit " + code + ")"));
    });
  });
}
const sql = (env, query, stage) => run("psql",["-X","-w","-A","-t","-v","ON_ERROR_STOP=1","-c",query],env,stage);
const relations = env => sql(env, "SELECT COALESCE(json_agg(json_build_array(c.relname,c.relkind) ORDER BY c.relname),'[]'::json) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','S','v','m','f')", "List relations").then(JSON.parse);
const writers = env => sql(env, "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user AND backend_type='client backend' AND pid<>pg_backend_pid()", "Check source connections").then(Number);
const outside = env => sql(env, "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','S','v','m','f') AND n.nspname NOT IN ('public','information_schema') AND n.nspname NOT LIKE 'pg_%'", "Check source schemas").then(Number);
async function counts(env, rows) {
  const names=rows.filter(([,kind])=>kind==="r"||kind==="p").map(([name])=>name);
  if(!names.length) return [];
  const q=names.map((name,i)=>"SELECT "+i+" AS i, count(*)::text AS n FROM public."+ident(name)).join(" UNION ALL ");
  return JSON.parse(await sql(env,"SELECT json_agg(n ORDER BY i) FROM ("+q+") AS counts","Verify table row counts"));
}
async function migrate() {
  const source=connection(process.env.DATABASE_URL,false);
  const target=connection(process.env.MIGRATION_DATABASE_URL,true);
  if(source.PGHOST===target.PGHOST && source.PGDATABASE===target.PGDATABASE) throw Error("Source and destination must differ");
  const sv=Number(await sql(source,"SHOW server_version_num","Source connection"));
  const tv=Number(await sql(target,"SHOW server_version_num","Destination connection"));
  if(sv<160000||sv>=170000||tv<170000) throw Error("Expected PostgreSQL 16 source and PostgreSQL 17 or newer destination; review migration tools");
  const rows=await relations(source);
  const dest=await relations(target);
  if(!rows.some(([,k])=>k==="r"||k==="p")) throw Error("Source has no application tables");
  if(await outside(source)) throw Error("Source contains non-public relations; manual review required");
  const large=Number(await sql(source,"SELECT count(*) FROM pg_largeobject_metadata","Check large objects"));
  if(large) throw Error("Source contains large objects; manual review required");
  console.log("[migration] Connections verified; source relations="+rows.length+"; destination relations="+dest.length+"; source other connections="+await writers(source));
  if(mode==="maintenance") {
    console.log("[migration] PREFLIGHT COMPLETE. Bot disabled in this instance. Confirm previous instance stopped before copy.");
    return;
  }
  if(mode!=="copy") throw Error("Unsupported migration mode");
  if(dest.length) throw Error("Destination is not empty; refusing to overwrite or rerun");
  if(await writers(source)) throw Error("Source still has other bot-role connections; refusing copy");
  const before=await counts(source,rows);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"jarvis-migration-"));
  await fs.chmod(dir,0o700);
  try {
    const dump=path.join(dir,"jarvis.dump"), list=path.join(dir,"restore.list"), script=path.join(dir,"restore.sql");
    await run("pg_dump",["-w","--format=custom","--schema=public","--no-owner","--no-privileges","--file="+dump],source,"Backup");
    await fs.chmod(dump,0o600);
    const toc=await run("pg_restore",["--list",dump],source,"Inspect backup");
    // Supabase already has public schema. Preserve its own schema ownership and comments.
    const filtered=toc.split("\n").filter(l=>!/^\d+;\s+\d+\s+\d+\s+(?:SCHEMA - public(?:\s|$)|COMMENT - SCHEMA public(?:\s|$))/.test(l)).join("\n")+"\n";
    await fs.writeFile(list,filtered,{mode:0o600});
    await run("pg_restore",["--no-owner","--no-privileges","--use-list="+list,"--file="+script,dump],source,"Prepare restore");
    await fs.chmod(script,0o600);
    if(await writers(source)) throw Error("Source connections returned; refusing restore");
    if((await relations(target)).length) throw Error("Destination no longer empty");
    const pre=path.join(dir,"pre.sql"), post=path.join(dir,"post.sql");
    await fs.writeFile(pre,"ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;\nALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;\n",{mode:0o600});
    await fs.writeFile(post,"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;\nREVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;\n",{mode:0o600});
    console.log("[migration] Backup prepared. Restoring application schema in one transaction.");
    await run("psql",["-X","-w","-v","ON_ERROR_STOP=1","--single-transaction","-f",pre,"-f",script,"-f",post],target,"Restore");
    const after=await counts(target,rows);
    const sourceAfter=await counts(source,rows);
    const targetRows=await relations(target);
    if(JSON.stringify(rows)!==JSON.stringify(targetRows)||JSON.stringify(before)!==JSON.stringify(after)||JSON.stringify(before)!==JSON.stringify(sourceAfter)||await writers(source)) throw Error("Verification mismatch; keep bot offline and review destination");
    console.log("[migration] COPY VERIFIED: "+rows.length+" relations; matching source and destination table counts. Bot remains offline. Explicit cutover required.");
  } finally {
    await fs.rm(dir,{recursive:true,force:true});
  }
}
// Health only; no public diagnostics, credentials, backup download or migration endpoint.
http.createServer((req,res)=>{res.writeHead(200,{"Content-Type":"text/plain","Cache-Control":"no-store"});res.end("Maintenance\n");}).listen(Number(process.env.PORT||3000),"0.0.0.0",()=>{
  migrate().catch(err=>{console.error("[migration] STOPPED: "+(err instanceof Error && !/Invalid URL/i.test(err.message) ? err.message.replace(/postgres(?:ql)?:\/\/\S+/gi,"[redacted]") : "invalid configuration"));});
});
