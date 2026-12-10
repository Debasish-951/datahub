import { defineConfig, InputTransformerFn } from "orval";
import path from "path";

const root = path.resolve(__dirname, "..", "..");
const apiClientReactSrc = path.resolve(root, "packages", "api-client-react", "src");
const apiZodSrc = path.resolve(root, "packages", "api-zod", "src");

// Our exports make assumptions about the title of the API being "Api" (i.e. generated output is `api.ts`).
const titleTransformer: InputTransformerFn = (config) => {
  config.info ??= {};
  config.info.title = "Api";

  return config;
};

export default defineConfig({
  "api-client-react": {
    input: {
      target: "./openapi.yaml",
      override: {
        transformer: titleTransformer,
      },
    },
    output: {
      workspace: apiClientReactSrc,
      target: "generated",
      client: "react-query",
      mode: "split",
      baseUrl: "/api",
      clean: true,
      prettier: true,
      override: {
        // The workspace uses TanStack Query 5. Orval cannot always detect it and
        // otherwise generates hooks for v4.
        query: { version: 5 },
        fetch: {
          includeHttpResponseReturnType: false,
        },
        mutator: {
          path: path.resolve(apiClientReactSrc, "custom-fetch.ts"),
          name: "customFetch",
        },
      },
    },
  },
  zod: {
    input: {
      target: "./openapi.yaml",
      override: {
        transformer: titleTransformer,
      },
    },
    output: {
      workspace: apiZodSrc,
      client: "zod",
      target: "generated",
      mode: "split",
      clean: true,
      prettier: true,
      override: {
        zod: {
          // The workspace uses zod 3. Orval otherwise picks the zod 4 call syntax
          // (e.g. zod.int()) from its own zod 4 dependency, and the output no longer
          // compiles. Change to 4 together with a zod 4 upgrade.
          version: 3,
          coerce: {
            // Query params always arrive as strings — a date-time query param (e.g.
            // /telemetry/:assetId?from=&to=) needs `date` coerced here too, or it comes
            // out as `zod.date()`, which rejects every string and 400s the endpoint.
            query: ['boolean', 'number', 'string', 'date'],
            param: ['boolean', 'number', 'string'],
            body: ['bigint', 'date'],
            response: ['bigint', 'date'],
          },
        },
        useDates: true,
        useBigInt: true,
      },
    },
  },
});
