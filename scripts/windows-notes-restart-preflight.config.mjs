export default {
  test: {
    environment: "node",
    include: ["scripts/windows-notes-restart-orchestration.test.js"],
    maxWorkers: 1,
  },
};
