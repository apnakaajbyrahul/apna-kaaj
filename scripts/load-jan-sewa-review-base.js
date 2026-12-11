const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { readDatabase, validateDatabase } = require("./validate-jan-sewa-data");

const EMPTY_PUBLISHED_DATABASE = {
  schemaVersion: 3,
  lastReviewed: null,
  notices: []
};
const EMPTY_HISTORY_DATABASE = { schemaVersion: 1, events: [] };

function baseFileExists(baseSha, repositoryPath, repositoryRoot) {
  return gitOutput(
    ["ls-tree", "-r", "--name-only", baseSha, "--", repositoryPath],
    repositoryRoot
  ).trim() !== "";
}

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

  const pullRequestDatabase = readDatabase(path.join(repositoryRoot, "data"));
  const validationErrors = validateDatabase(pullRequestDatabase);
  if (validationErrors.length) {
    throw new Error(`Jan Sewa data validation failed:\n- ${validationErrors.join("\n- ")}`);
  }

  const files = [
    {
      repositoryPath: "data/jan-sewa-sources.json",
      destination: path.join(outputDir, "data", "jan-sewa-sources.json"),
      existsInBase: baseFileExists(baseSha, "data/jan-sewa-sources.json", repositoryRoot)
    },
    {
      repositoryPath: ".github/data/jan-sewa-pending.json",
      destination: path.join(outputDir, ".github", "data", "jan-sewa-pending.json"),
      existsInBase: baseFileExists(
        baseSha,
        ".github/data/jan-sewa-pending.json",
        repositoryRoot
      ),
      fallbackContents: `${JSON.stringify({
        ...pullRequestDatabase.pending,
        pending: []
      }, null, 2)}\n`
    },
    {
      repositoryPath: "data/jan-sewa-notice-history.json",
      destination: path.join(outputDir, "data", "jan-sewa-notice-history.json"),
      existsInBase: baseFileExists(
        baseSha,
        "data/jan-sewa-notice-history.json",
        repositoryRoot
      ),
      fallbackContents: `${JSON.stringify(EMPTY_HISTORY_DATABASE, null, 2)}\n`
    }
  ];
  const publishedPath = "data/jan-sewa-notices.json";
  const publishedOutputPath = path.join(outputDir, publishedPath);
  const publishedExists = baseFileExists(baseSha, publishedPath, repositoryRoot);

  fs.mkdirSync(path.join(outputDir, "data"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, ".github", "data"), { recursive: true });

  if (!files[0].existsInBase) {
    throw new Error(
      "Required base source registry is missing: data/jan-sewa-sources.json "
      + "does not exist in the base commit."
    );
  }

  files.forEach(({
    repositoryPath,
    destination,
    existsInBase,
    fallbackContents
  }) => {
    let contents;
    if (existsInBase) {
      contents = gitOutput(["show", `${baseSha}:${repositoryPath}`], repositoryRoot);
    } else if (fallbackContents !== undefined) {
      contents = fallbackContents;
    } else {
      contents = gitOutput(["show", `${baseSha}:${repositoryPath}`], repositoryRoot);
    }
    fs.writeFileSync(destination, contents);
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

module.exports = {
  EMPTY_HISTORY_DATABASE,
  EMPTY_PUBLISHED_DATABASE,
  loadBaseNotificationData
};
