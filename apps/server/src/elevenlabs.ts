import { mkdir, writeFile } from "node:fs/promises";
import {
  agentConfig,
  dynamicVariableNames,
  type ElevenLabsRealtimeModel,
  type VoiceToolName,
} from "@night-companion/shared";

const agentName = "night-companion";
const toolMarker = "Night Companion demo. ";
// Sarah, a warm and reassuring adult English voice from GET /v1/voices.
const sarahVoiceId = "EXAVITQu4vr4xnSDxMaL";

export function elevenLabsRequest(key: string, request: typeof fetch = fetch) {
  return async function api<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const headers = new Headers({ "xi-api-key": key });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    let response: Response;
    try {
      response = await request(`https://api.elevenlabs.io/v1/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new Error(
        "Could not reach ElevenLabs. Check the server’s internet connection.",
      );
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(
        `ElevenLabs ${method} ${path.split("?")[0]} returned HTTP ${response.status}.`,
      );
    }
    return response.json();
  };
}

type Agent = { agent_id: string; name: string };
type Tool = {
  id: string;
  tool_config: { name: string; type: string; description?: string };
};
type Voice = {
  voice_id: string;
  name: string;
  labels?: { language?: string; gender?: string };
};

export interface ProvisionedAgent {
  agentId: string;
  voiceId: string;
  toolNames: Partial<Record<VoiceToolName, string>>;
}

export async function provisionAgent(
  api: ReturnType<typeof elevenLabsRequest>,
  voiceOverride?: string,
  realtimeModel: ElevenLabsRealtimeModel = "eleven_realtime_v1_max",
): Promise<ProvisionedAgent> {
  const agentMatches: Agent[] = [];
  let agentCursor: string | null = null;
  do {
    const query = new URLSearchParams({ search: agentName });
    if (agentCursor) query.set("cursor", agentCursor);
    const page: { agents: Agent[]; next_cursor?: string | null } = await api(
      `convai/agents?${query}`,
    );
    agentMatches.push(
      ...page.agents.filter((agent) => agent.name === agentName),
    );
    agentCursor = page.next_cursor ?? null;
  } while (agentCursor);
  if (agentMatches.length > 1)
    throw new Error(
      `Multiple agents are named ${agentName}. Rename the duplicates.`,
    );
  const existing = agentMatches[0];

  const { voices } = await api<{ voices: Voice[] }>("voices");
  const voice = voices.find(
    ({ voice_id }) => voice_id === (voiceOverride ?? sarahVoiceId),
  );
  if (!voice) {
    throw new Error(
      "The Mara voice is unavailable. Set ELEVENLABS_VOICE_ID to a voice listed for this workspace.",
    );
  }

  const workspaceTools: Tool[] = [];
  let toolCursor: string | null = null;
  do {
    const query = new URLSearchParams();
    if (toolCursor) query.set("cursor", toolCursor);
    const page: { tools: Tool[]; next_cursor?: string | null } = await api(
      toolCursor ? `convai/tools?${query}` : "convai/tools",
    );
    workspaceTools.push(...page.tools);
    toolCursor = page.next_cursor ?? null;
  } while (toolCursor);

  const toolNames: ProvisionedAgent["toolNames"] = {};
  const toolIds: string[] = [];
  for (const tool of agentConfig.tools) {
    const named = (name: string) =>
      workspaceTools.filter((item) => item.tool_config.name === name);
    const isManaged = ({ tool_config }: Tool) =>
      tool_config.type === "client" &&
      tool_config.description?.startsWith(toolMarker);
    const baseMatches = named(tool.name);
    const prefixedMatches = named(`nc_${tool.name}`);
    const name =
      baseMatches.some((item) => !isManaged(item)) ||
      prefixedMatches.some(isManaged)
        ? `nc_${tool.name}`
        : tool.name;
    const matches = named(name);
    if (matches.length > 1 || matches.some((item) => !isManaged(item))) {
      throw new Error(`Resolve the workspace tool name clash for ${name}.`);
    }
    const current = matches[0];
    const parameters = {
      type: tool.parameters.type,
      properties: Object.fromEntries(
        Object.entries(tool.parameters.properties).map(([field, spec]) => [
          field,
          "minLength" in spec
            ? { type: spec.type, description: spec.description }
            : spec,
        ]),
      ),
      required: "required" in tool.parameters ? tool.parameters.required : [],
    };
    const body = {
      tool_config: {
        type: "client",
        name,
        description: toolMarker + tool.description,
        expects_response: true,
        pre_tool_speech: "off",
        parameters,
      },
    };
    const saved = current
      ? await api<Tool>(
          `convai/tools/${encodeURIComponent(current.id)}`,
          "PATCH",
          body,
        )
      : await api<Tool>("convai/tools", "POST", body);
    toolIds.push(saved.id);
    if (name !== tool.name) toolNames[tool.name] = name;
  }

  const body = {
    name: agentName,
    conversation_config: {
      realtime_model: realtimeModel,
      tts: { voice_id: voice.voice_id },
      conversation: {
        max_duration_seconds: 900,
        client_events: [
          "audio",
          "interruption",
          "vad_score",
          "user_transcript",
          "agent_response",
          "agent_response_correction",
          "client_tool_call",
          "agent_response_complete",
        ],
      },
      turn: { turn_timeout: 25 },
      agent: {
        first_message: agentConfig.firstMessage,
        language: "en",
        dynamic_variables: {
          dynamic_variable_placeholders: Object.fromEntries(
            dynamicVariableNames.map((name) => [name, ""]),
          ),
        },
        prompt: {
          prompt: agentConfig.systemPrompt,
          ...(realtimeModel === "eleven_realtime_v1_max"
            ? { max_tokens: 1024 }
            : {}),
          tool_ids: toolIds,
          built_in_tools: { end_call: null },
        },
      },
    },
    platform_settings: {
      auth: { enable_auth: true },
      overrides: {
        conversation_config_override: {
          agent: { first_message: true, prompt: { prompt: true } },
        },
      },
    },
  };
  const saved = existing
    ? await api<Agent>(
        `convai/agents/${encodeURIComponent(existing.agent_id)}`,
        "PATCH",
        body,
      )
    : await api<Agent>("convai/agents/create", "POST", body);

  return { agentId: saved.agent_id, voiceId: voice.voice_id, toolNames };
}

export async function cacheAgent(agent: ProvisionedAgent) {
  const directory = new URL("../../../data/", import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(
    new URL("elevenlabs-agent.json", directory),
    `${JSON.stringify(agent, null, 2)}\n`,
  );
}
