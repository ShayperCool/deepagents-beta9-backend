# deepagents-beta9-backend

Beta9 sandbox backend for [Deep Agents JavaScript](https://docs.langchain.com/oss/javascript/deepagents/sandboxes). It runs on Bun and uses `@beamcloud/beam-js` as the Beta9 transport client.

## Install

```sh
bun add deepagents-beta9-backend deepagents
```

To work from a checkout, run `bun install && bun run build`, then add the checkout's absolute path to your application. A package archive is also attached to each GitHub release.

## Use

```ts
import { createDeepAgent } from "deepagents";
import { Beta9Sandbox, configureBeta9, Image } from "deepagents-beta9-backend";

configureBeta9({
  token: process.env.BETA9_TOKEN!,
  workspaceId: process.env.BETA9_WORKSPACE_ID!,
  gatewayUrl: process.env.BETA9_GATEWAY_URL!,
});

const backend = await Beta9Sandbox.create({
  name: "my-deep-agent",
  image: new Image({ pythonVersion: "python3.11" }),
  cpu: 1,
  memory: 1024,
  keepWarmSeconds: 300,
});

try {
  const agent = createDeepAgent({
    model: "openai:gpt-5.5",
    backend,
  });
  const input = {
    messages: [{ role: "user", content: "Run pwd in the sandbox" }],
  } as unknown as Parameters<typeof agent.invoke>[0];
  const result = await agent.invoke(input);
  console.log(result.messages.at(-1)?.content);
} finally {
  await backend.terminate();
}
```

Use `Beta9Sandbox.connect(id)` to resume an existing sandbox. The caller controls sandbox creation and termination. `configureBeta9` sets the Beam JS client's process-wide options, so call it once before using the backend. Beta9's gateway URL must point to its HTTP API, usually port 1994.

`Image` and `Sandbox` are re-exports of the original classes from `@beamcloud/beam-js`. `Beta9Sandbox` is this package's adapter: it wraps the Beam client's `SandboxInstance` and extends Deep Agents' `BaseSandbox`. Deep Agents gets `execute`, `ls`, `read_file`, `write_file`, `edit_file`, `glob`, and `grep` through that contract. The input cast works around a `deepagents@1.13.4` type inference issue in `agent.invoke`; it has no runtime effect.

## Large output

With a gateway and worker that support `SandboxExecStream`, `execute` streams combined stdout and stderr in bounded messages and returns the complete UTF-8 output and exit code. The sandbox process manager and the adapter still retain output in memory. If the streaming endpoint is unavailable, the adapter redirects output to a temporary file inside the sandbox and removes the file after reading it. An interrupted command stream reports an error, since rerunning the command can repeat its side effects.

`downloadFiles` uses the Beta9 file range API to read and verify byte-exact chunks. Older gateways that reject large whole-file responses can still use shell-based chunk reads.

## Verify against self-hosted Beta9

```sh
bun install
bun run build
export BETA9_GATEWAY_URL=https://your-beta9-gateway.example
export BETA9_TOKEN=...
export BETA9_WORKSPACE_ID=...
bun run test:integration
```

The gateway URL must point to Beta9's HTTP API. The tests skip when these three environment variables are absent. Obtain a token and workspace ID through your own Beta9 deployment; do not commit the token.
