export const COMMUNITY_BACKUP_MARKER: string;
export const DEFAULT_KEEP_LATEST: number;

export class PurgeError extends Error {
	readonly code: string;
	constructor(code: string, message: string);
}

export interface CommunityBackupEntry {
	id: string;
	createdAt: string;
	bytes: number;
}

export interface CommunityBackupUsage {
	root: string;
	backups: CommunityBackupEntry[];
	totalBytes: number;
}

export interface CommunityPrunePlan {
	root: string;
	keepLatest: number;
	totalBytes: number;
	retained: Array<CommunityBackupEntry & { reason: "keep_latest" }>;
	remove: CommunityBackupEntry[];
	confirmation: string;
}

export type CommunityPruneResult =
	| { status: "completed"; removed: CommunityBackupEntry[]; remaining: string[]; failed?: undefined }
	| { status: "cancelled"; removed: CommunityBackupEntry[]; remaining: string[]; failed?: undefined }
	| { status: "failed"; removed: CommunityBackupEntry[]; remaining: string[]; failed: { id: string; code: string; message: string } };

export function inspectCommunityBackups(options?: { backupRoot?: string }): CommunityBackupUsage;
export function createCommunityPrunePlan(options?: { backupRoot?: string; keepLatest?: number }): CommunityPrunePlan;
export function applyCommunityPrune(options?: {
	backupRoot?: string;
	keepLatest?: number;
	confirmation?: string;
	signal?: AbortSignal;
	trash?: (path: string) => void | Promise<void>;
}): Promise<CommunityPruneResult>;
