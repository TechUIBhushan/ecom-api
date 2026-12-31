export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public fields: string[] = [],
  ) {
    super(code.replaceAll("_", " ").toLowerCase());
  }
}
export function requireValue<T>(
  value: T | null | undefined,
  status = 404,
  code = "NOT_FOUND",
): T {
  if (value == null) throw new ApiError(status, code);
  return value;
}
