import fs from "fs-extra";

export function installPrepareLockSignalCleanup(
	lockPath: string,
	exit: (code: number) => never = (code) => process.exit(code),
): () => void {
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		fs.removeSync(lockPath);
	};
	const onTerminate = () => {
		release();
		exit(143);
	};
	const onInterrupt = () => {
		release();
		exit(130);
	};
	process.once("SIGTERM", onTerminate);
	process.once("SIGINT", onInterrupt);
	return () => {
		process.removeListener("SIGTERM", onTerminate);
		process.removeListener("SIGINT", onInterrupt);
		release();
	};
}
