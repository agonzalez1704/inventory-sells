// Same frame as BandejaView, so the inbox replaces it without a jump.
export default function Loading() {
  return (
    <div
      aria-busy
      data-alto="completo"
      className="flex min-h-0 flex-1 animate-pulse overflow-hidden rounded-2xl border border-border bg-background"
    >
      <div className="w-full space-y-3 border-border p-4 lg:w-80 lg:border-r">
        <div className="h-7 w-32 rounded-lg bg-muted" />
        <div className="h-10 rounded-lg bg-muted" />
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-14 rounded-lg bg-muted/60" />
        ))}
      </div>
      <div className="hidden flex-1 bg-page lg:block" />
    </div>
  );
}
