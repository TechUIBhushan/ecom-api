import { z } from "zod";
import { paths } from "./http";

export function describe(
  method: string,
  path: string,
  name: string,
  status: number,
  data?: z.ZodType,
  tag = "checkout",
) {
  const operation = paths[path][method] as {
    operationId: string;
    tags: string[];
    responses: Record<string, unknown>;
  };
  operation.operationId = name;
  operation.tags = [tag];
  delete operation.responses["2XX"];
  operation.responses[status] = data
    ? {
        description: "Success",
        content: {
          "application/json": {
            schema: z.toJSONSchema(
              z.object({
                data,
                meta: z.object({
                  requestId: z.uuid(),
                  nextCursor: z.string().nullable().optional(),
                }),
              }),
            ),
          },
        },
      }
    : { description: "No content" };
}
