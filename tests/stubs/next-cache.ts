// Outside Next there is no data cache: the website's loaders read Supabase
// directly on every call.
export function unstable_cache<T extends (...args: never[]) => unknown>(fn: T): T {
  return fn;
}

export function revalidateTag(): void {}

export function revalidatePath(): void {}
