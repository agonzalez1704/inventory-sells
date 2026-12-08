export default function Loading() {
  return (
    <section className="mx-auto max-w-2xl space-y-4">
      <div className="h-8 w-48 animate-pulse rounded-lg bg-muted" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-[172px] animate-pulse rounded-2xl bg-muted" />
      ))}
    </section>
  );
}
