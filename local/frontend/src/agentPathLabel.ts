export const formatAgentPathLabel = (description: string, maxLength = 13) => {
  const pathSegments = description
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  const agentSegments =
    pathSegments[0] === "root" && pathSegments.length > 1
      ? pathSegments.slice(1)
      : pathSegments;
  if (agentSegments.length === 0) return "root";

  const leaf = agentSegments[agentSegments.length - 1];
  const abbreviatedParents = agentSegments
    .slice(0, -1)
    .map((segment) => `${segment.slice(0, 2)}…`);
  const parentPrefix =
    abbreviatedParents.length > 0 ? `${abbreviatedParents.join("/")}/` : "";
  const leafBudget = maxLength - parentPrefix.length;
  if (leafBudget >= 3) {
    const abbreviatedLeaf =
      leaf.length > leafBudget
        ? `${leaf.slice(0, leafBudget - 1)}…`
        : leaf;
    return `${parentPrefix}${abbreviatedLeaf}`;
  }

  const compactPrefix = abbreviatedParents.length > 0 ? "…/" : "";
  const compactLeafBudget = Math.max(2, maxLength - compactPrefix.length);
  return `${compactPrefix}${
    leaf.length > compactLeafBudget
      ? `${leaf.slice(0, compactLeafBudget - 1)}…`
      : leaf
  }`;
};
