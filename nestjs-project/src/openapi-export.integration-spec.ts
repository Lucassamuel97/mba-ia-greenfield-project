import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportSpec } from './openapi-export';

describe('exportSpec (integration)', () => {
  let outputPath: string;
  let document: Record<string, unknown>;

  beforeAll(async () => {
    outputPath = join(tmpdir(), `openapi-test-${Date.now()}.json`);
    await exportSpec(outputPath);
    document = JSON.parse(readFileSync(outputPath, 'utf-8')) as Record<
      string,
      unknown
    >;
  }, 30_000);

  it('exports a valid OpenAPI 3.x document', () => {
    expect(document.openapi).toMatch(/^3\./);
  });

  it('sets info.title to "StreamTube API"', () => {
    const info = document.info as Record<string, unknown>;
    expect(info.title).toBe('StreamTube API');
  });

  it('sets info.version to "1.0"', () => {
    const info = document.info as Record<string, unknown>;
    expect(info.version).toBe('1.0');
  });

  it('includes access-token Bearer security scheme', () => {
    const components = document.components as Record<string, unknown>;
    const schemes = components.securitySchemes as Record<
      string,
      Record<string, unknown>
    >;
    expect(schemes['access-token']).toMatchObject({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });
  });

  it('includes non-empty components.schemas from DTO inference', () => {
    const components = document.components as Record<string, unknown>;
    const schemas = components.schemas as Record<string, unknown>;
    expect(Object.keys(schemas).length).toBeGreaterThan(0);
  });

  it('includes ApiErrorEnvelope schema with expected properties', () => {
    const components = document.components as Record<string, unknown>;
    const schemas = components.schemas as Record<
      string,
      Record<string, unknown>
    >;
    expect(schemas['ApiErrorEnvelope']).toBeDefined();
    const props = schemas['ApiErrorEnvelope'].properties as Record<
      string,
      unknown
    >;
    expect(props).toHaveProperty('statusCode');
    expect(props).toHaveProperty('error');
    expect(props).toHaveProperty('message');
    expect(props).toHaveProperty('code');
  });

  it('has at least one path with a 401 response referencing ApiErrorEnvelope', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const apiErrorRef = '#/components/schemas/ApiErrorEnvelope';

    const hasRef = Object.values(paths).some((methods) =>
      Object.values(methods).some((operation) => {
        const responses = operation.responses as Record<
          string,
          Record<string, unknown>
        >;
        const r401 = responses?.['401'];
        if (!r401) return false;
        const content = r401.content as Record<string, Record<string, unknown>>;
        const jsonContent = content?.['application/json'];
        const schema = jsonContent?.schema as Record<string, unknown>;
        return schema?.['$ref'] === apiErrorRef;
      }),
    );

    expect(hasRef).toBe(true);
  });

  it('protected auth endpoints include access-token security requirement', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const protectedPaths = [
      { path: '/auth/logout', method: 'post' },
      { path: '/auth/me', method: 'get' },
    ];

    for (const { path, method } of protectedPaths) {
      const operation = paths[path]?.[method];
      expect(operation).toBeDefined();
      const security = operation?.security as Array<Record<string, unknown>>;
      expect(security).toBeDefined();
      expect(security.some((req) => 'access-token' in req)).toBe(true);
    }
  });

  it('all auth endpoints have a non-empty summary', () => {
    const paths = document.paths as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    const authPaths = Object.entries(paths).filter(([p]) =>
      p.startsWith('/auth/'),
    );

    expect(authPaths.length).toBeGreaterThan(0);

    for (const [, methods] of authPaths) {
      for (const operation of Object.values(methods)) {
        expect(typeof operation.summary).toBe('string');
        expect((operation.summary as string).length).toBeGreaterThan(0);
      }
    }
  });

  describe('video operations', () => {
    const API_ERROR_REF = '#/components/schemas/ApiErrorEnvelope';
    const VIDEO_OPERATIONS = [
      { method: 'post', path: '/videos' },
      { method: 'get', path: '/videos/{publicId}' },
      { method: 'post', path: '/videos/{publicId}/upload/part-urls' },
      { method: 'get', path: '/videos/{publicId}/upload/parts' },
      { method: 'post', path: '/videos/{publicId}/upload/complete' },
      { method: 'delete', path: '/videos/{publicId}/upload' },
      { method: 'get', path: '/videos/{publicId}/playback-url' },
      { method: 'get', path: '/videos/{publicId}/download-url' },
    ];

    type Operation = Record<string, unknown>;

    function operationsUnderVideos(): Record<
      string,
      Record<string, Operation>
    > {
      const paths = document.paths as Record<string, Record<string, Operation>>;
      return Object.fromEntries(
        Object.entries(paths).filter(([path]) => path.startsWith('/videos')),
      );
    }

    it('documents exactly the eight operations of /videos', () => {
      const documented = Object.entries(operationsUnderVideos()).flatMap(
        ([path, methods]) =>
          Object.keys(methods).map((method) => ({ method, path })),
      );

      expect(documented).toHaveLength(VIDEO_OPERATIONS.length);
      expect(documented).toEqual(expect.arrayContaining(VIDEO_OPERATIONS));
    });

    it.each(VIDEO_OPERATIONS)(
      '$method $path requires the access token, has a summary and answers errors in the standard envelope',
      ({ method, path }) => {
        const operation = operationsUnderVideos()[path]?.[method];
        expect(operation).toBeDefined();

        const security = operation.security as Record<string, unknown>[];
        expect(security.some((entry) => 'access-token' in entry)).toBe(true);
        expect((operation.summary as string).length).toBeGreaterThan(0);

        const responses = operation.responses as Record<
          string,
          { content?: Record<string, { schema?: Record<string, unknown> }> }
        >;
        const errorCodes = Object.keys(responses).filter(
          (code) => Number(code) >= 400,
        );
        expect(errorCodes).toContain('401');
        for (const code of errorCodes) {
          expect(
            responses[code].content?.['application/json']?.schema?.['$ref'],
          ).toBe(API_ERROR_REF);
        }
      },
    );
  });

  describe('committed contract', () => {
    it('openapi.json at the project root is what the application exports now', () => {
      const committed = JSON.parse(
        readFileSync(join(process.cwd(), 'openapi.json'), 'utf-8'),
      ) as Record<string, unknown>;

      // When this fails, run `npm run openapi:export` and commit the result.
      expect(committed).toEqual(document);
    });
  });
});
