const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const EMPTY_PUBLISHED_DATABASE = {
  schemaVersion: 2,
  lastReviewed: null,
  notices: []
};

function gitOutput(args, repositoryRoot) {
  return execFileSync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8"
  });
}

function loadBaseNotificationData({ baseSha, outputDir, repositoryRoot = process.cwd() }) {
  if (!baseSha || !outputDir) {
    throw new Error("baseSha and outputDir are required.");
  }

  const files = [
    ["data/jan-sewa-sources.json", path.join(outputDir, "data", "jan-sewa-sources.json")],
    [".github/data/jan-sewa-pending.json", path.join(outputDir, ".github", "data", "jan-sewa-pending.json")]
  ];
  const publishedPath = "data/jan-sewa-notices.json";
  const publishedOutputPath = path.join(outputDir, publishedPath);
  const publishedExists = gitOutput(
    ["ls-tree", "-r", "--name-only", baseSha, "--", publishedPath],
    repositoryRoot
  ).trim() !== "";

  fs.mkdirSync(path.join(outputDir, "data"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, ".github", "data"), { recursive: true });

  files.forEach(([repositoryPath, destination]) => {
    fs.writeFileSync(
      destination,
      gitOutput(["show", `${baseSha}:${repositoryPath}`], repositoryRoot)
    );
  });

  const publishedContents = publishedExists
    ? gitOutput(["show", `${baseSha}:${publishedPath}`], repositoryRoot)
    : `${JSON.stringify(EMPTY_PUBLISHED_DATABASE, null, 2)}\n`;
  fs.writeFileSync(publishedOutputPath, publishedContents);
}

function main() {
  const [baseSha, outputDir] = process.argv.slice(2);
  try {
    loadBaseNotificationData({ baseSha, outputDir });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { EMPTY_PUBLISHED_DATABASE, loadBaseNotificationData };
