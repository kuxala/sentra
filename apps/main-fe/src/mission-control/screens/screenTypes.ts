import type { Agent, AgentState } from "../types";

/** Props of every virtual-computer screen (the content inside the window). */
export interface ScreenProps {
  agent: Agent;
  state: AgentState;
}
