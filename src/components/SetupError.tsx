export function SetupError({ error }: { error: string }) {
  return (
    <div className="setup" role="alert" data-testid="setup-error">
      <strong>Setup error.</strong> {error}
      <div className="small">Commands: <code>npm run db:init</code> → <code>npm run db:stage</code> → open Incoming Documents and Load.</div>
    </div>
  );
}
