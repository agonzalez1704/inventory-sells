// Same container and block heights as the page, so the swap does not jump.
export default function Loading() {
  return (
    <div aria-busy className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">
      <div className="h-8 w-40 animate-pulse rounded-lg bg-muted" />
      <div className="h-36 animate-pulse rounded-2xl bg-muted" />
      <div className="h-64 animate-pulse rounded-2xl bg-muted" />
    </div>
  );
}
