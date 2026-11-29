import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { SandboxInstance } from "@beamcloud/beam-js";
import { Beta9Sandbox, configureBeta9 } from "../src/index.ts";

const fileChunkSize = 1024 * 1024;
const largeFile = Buffer.concat([Buffer.alloc(fileChunkSize, 0xff), Buffer.from([0, 42, 0xfe])]);
const rangedPath = "/tmp/a file #1.bin";
const requestedRanges: Array<[number, number]> = [];

function execStream(frames: Iterable<unknown>): Response {
  const pending = frames[Symbol.iterator]();
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    pull(controller) {
      const frame = pending.next();
      if (frame.done) {
        controller.close();
        return;
      }
      const line = encoder.encode(`${JSON.stringify(frame.value)}\n`);
      controller.enqueue(line.subarray(0, 10));
      controller.enqueue(line.subarray(10));
    },
  }));
}

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    expect(request.headers.get("Authorization")).toBe("Bearer test-token");
    if (url.pathname.endsWith("/stream")) {
      if (url.pathname.includes("/legacy/")) return new Response(null, { status: 404 });
      if (url.pathname.includes("/interrupted/")) return execStream([{ result: { pid: 12 } }]);
      const body = await request.json() as { command: string };
      expect(body.command).toContain('exec sh -lc "$1" 2>&1');
      const letter = Buffer.from("€");
      const block = Buffer.alloc(64 * 1024, "x").toString("base64");
      return execStream((function* () {
        yield { result: { pid: 12 } };
        yield { result: { stdout: letter.subarray(0, 1).toString("base64") } };
        yield { result: { stdout: letter.subarray(1).toString("base64") } };
        for (let i = 0; i < 272; i++) yield { result: { stdout: block } };
        yield { result: { stderr: Buffer.from("problem").toString("base64") } };
        yield { result: { exitCode: 23 } };
      })());
    }
    const [, encodedPath] = url.pathname.split("/files/download/");
    if (encodedPath) {
      const path = decodeURIComponent(encodedPath);
      const offset = Number(url.searchParams.get("offset"));
      const length = Number(url.searchParams.get("length"));
      if (path === rangedPath) {
        requestedRanges.push([offset, length]);
        return Response.json({ ok: true, data: largeFile.subarray(offset, offset + length).toString("base64") });
      }
      if (path === "/legacy/large") {
        return Response.json({ message: "grpc: received message larger than max" }, { status: 429 });
      }
      return Response.json({ ok: true, data: Buffer.from("old gateway").toString("base64") });
    }
    return new Response(null, { status: 404 });
  },
});

beforeAll(() => configureBeta9({ token: "test-token", workspaceId: "test", gatewayUrl: server.url.href }));
afterAll(() => server.stop(true));

function createBackend(id: string) {
  const exec = mock(async (argv: string[]) => {
    const block = /skip=(\d+)/.exec(argv[2]);
    const offset = Number(block?.[1] ?? 0) * fileChunkSize;
    const chunk = largeFile.subarray(offset, offset + fileChunkSize);
    return { wait: async () => 0, stdout: { read: async () => block ? chunk.toString("base64") : "" } };
  });
  const sandbox = {
    sandboxId: id,
    containerId: id,
    exec,
    fs: {
      stat: async (path: string) => ({ isDir: false, size: path.endsWith("/output") ? 11 : largeFile.length }),
      readText: async () => "23",
    },
  } as unknown as SandboxInstance;
  return { backend: new Beta9Sandbox({ sandbox }), exec };
}

test("streams 17 MiB with UTF-8 across frames and preserves the exit code", async () => {
  const { backend, exec } = createBackend("native");
  const result = await backend.execute("printf test; exit 23");
  expect(result).toEqual({ output: `€${"x".repeat(17 * fileChunkSize)}problem`, exitCode: 23, truncated: false });
  expect(exec).not.toHaveBeenCalled();
});

test("does not run the command again after the stream starts", async () => {
  const { backend, exec } = createBackend("interrupted");
  await expect(backend.execute("printf test")).rejects.toThrow("closed before process exit");
  expect(exec).not.toHaveBeenCalled();
});

test("uses native ranges for binary files with escaped paths", async () => {
  const { backend, exec } = createBackend("native");
  expect(await backend.downloadFiles([rangedPath])).toEqual([{ path: rangedPath, content: largeFile, error: null }]);
  expect(requestedRanges).toEqual([[0, fileChunkSize], [fileChunkSize, 3]]);
  expect(exec).not.toHaveBeenCalled();
});

test("keeps large file reads and exec working on older gateways", async () => {
  const { backend, exec } = createBackend("legacy");
  expect(await backend.execute("printf test")).toEqual({ output: "old gateway", exitCode: 23, truncated: false });
  expect(exec).toHaveBeenCalledTimes(2);
  expect(await backend.downloadFiles(["/legacy/large"])).toEqual([
    { path: "/legacy/large", content: largeFile, error: null },
  ]);
  expect(exec).toHaveBeenCalledTimes(4);
});
