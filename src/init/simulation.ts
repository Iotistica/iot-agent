import type { AgentInitContext } from './context.js';

export async function initSimulationMode(ctx: AgentInitContext): Promise<void> {
	ctx.simulationOrchestrator = undefined;
}
