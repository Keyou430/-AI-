import { userFacingError } from './userFacingError';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { IMAGE_ASSET_DIRECTORY } from './imageTextAssets';

export interface StorageLocation {
  directory: string;
  pendingDirectory?: string;
  migrationError?: string;
}

const databaseName = 'video-remix-history.sqlite';
const referenceVideoDirectory = 'reference-video-v3';

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

/** 迁移数据库、图文素材和 3.0 参考视频账号树，源目录始终保留。 */
export class StorageLocationService {
  private readonly configPath: string;
  private location: StorageLocation;
  private migrationError = '';

  constructor(private readonly defaultDirectory: string, private readonly migrateImages = true) {
    this.configPath = path.join(defaultDirectory, 'storage-location.json');
    this.location = { directory: defaultDirectory };
    if (fs.existsSync(this.configPath)) {
      const config: unknown = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (
        !config ||
        typeof config !== 'object' ||
        !('directory' in config) ||
        typeof config.directory !== 'string' ||
        !path.isAbsolute(config.directory) ||
        ('pendingDirectory' in config &&
          (typeof config.pendingDirectory !== 'string' || !path.isAbsolute(config.pendingDirectory)))
      ) {
        throw new Error('存储地址配置无效，请检查本设备的存储设置。');
      }
      this.location = {
        directory: config.directory,
        ...('pendingDirectory' in config ? { pendingDirectory: config.pendingDirectory as string } : {}),
      };
    }
  }

  get(): StorageLocation {
    return { ...this.location, ...(this.migrationError ? { migrationError: this.migrationError } : {}) };
  }

  private save(location: StorageLocation): void {
    fs.mkdirSync(this.defaultDirectory, { recursive: true });
    const temporaryPath = this.configPath + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporaryPath, JSON.stringify(location) + '\n', { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temporaryPath, this.configPath);
      this.location = location;
      this.migrationError = '';
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
  }

  schedule(directory: string): StorageLocation {
    if (!path.isAbsolute(directory)) throw new Error('请选择有效的绝对目录。');
    const target = fs.realpathSync(directory);
    if (!fs.statSync(target).isDirectory()) throw new Error('请选择文件夹作为存储地址。');
    if (target === fs.realpathSync(this.location.directory)) {
      this.save({ directory: this.location.directory });
      return this.get();
    }
    this.assertDestinationEmpty(target);
    fs.accessSync(target, fs.constants.W_OK);
    this.save({ directory: this.location.directory, pendingDirectory: target });
    return this.get();
  }

  private assertDestinationEmpty(directory: string): void {
    const sourceDirectory = path.resolve(this.location.directory);
    const targetDirectory = path.resolve(directory);
    if (isWithin(sourceDirectory, targetDirectory) || isWithin(targetDirectory, sourceDirectory)) {
      throw new Error('不能将存储目录迁移到源目录或其子目录，避免迁移源与目标重叠。');
    }
    if (this.migrateImages && fs.existsSync(path.join(directory, IMAGE_ASSET_DIRECTORY))) {
      throw new Error('所选目录已有图文图片，请选择其他目录，避免覆盖已有素材。');
    }
    if (fs.existsSync(path.join(directory, referenceVideoDirectory))) {
      throw new Error('选择目录已有参考视频素材，请选择空目录以避免覆盖本地素材。');
    }
    const sourceAssets = path.resolve(this.location.directory, IMAGE_ASSET_DIRECTORY);
    if (this.migrateImages && isWithin(sourceAssets, targetDirectory)) {
      throw new Error('不能将图片目录或其子目录作为迁移目标。');
    }
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (fs.existsSync(path.join(directory, databaseName + suffix))) {
        throw new Error('所选目录已有应用数据库，请选择其他目录，避免覆盖已有记录。');
      }
    }
  }

  private copyReferenceTree(source: string, target: string, copied: string[], createdDirectories: string[]): void {
    const sourceStat = fs.lstatSync(source);
    if (sourceStat.isSymbolicLink()) throw new Error('参考视频素材目录包含符号链接，已停止迁移。');
    if (!sourceStat.isDirectory()) throw new Error('参考视频素材根路径必须是目录。');
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target);
      createdDirectories.push(target);
    } else {
      throw new Error('目标参考视频素材目录已存在，拒绝覆盖。');
    }
    for (const name of fs.readdirSync(source)) {
      const from = path.join(source, name);
      const to = path.join(target, name);
      const stat = fs.lstatSync(from);
      if (stat.isSymbolicLink()) throw new Error(`参考视频素材包含符号链接：${name}`);
      if (stat.isDirectory()) {
        this.copyReferenceTree(from, to, copied, createdDirectories);
      } else if (stat.isFile()) {
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
        copied.push(to);
      } else {
        throw new Error(`参考视频素材包含不支持的文件：${name}`);
      }
    }
  }

  /** 激活迁移；失败只回滚本次创建的目标文件/空目录，源数据不删除。 */
  activatePending(): string {
    const target = this.location.pendingDirectory;
    if (!target) return this.location.directory;
    const copied: string[] = [];
    const createdDirectories: string[] = [];
    try {
      this.assertDestinationEmpty(target);
      fs.accessSync(target, fs.constants.W_OK);
      const source = path.join(this.location.directory, databaseName);
      if (!fs.existsSync(source)) throw new Error('原存储目录的数据库不存在，已停止迁移。');
      for (const suffix of ['', '-wal', '-journal']) {
        if (!fs.existsSync(source + suffix)) continue;
        const destination = path.join(target, databaseName + suffix);
        fs.copyFileSync(source + suffix, destination, fs.constants.COPYFILE_EXCL);
        copied.push(destination);
      }
      const sourceAssets = path.join(this.location.directory, IMAGE_ASSET_DIRECTORY);
      if (this.migrateImages && fs.existsSync(sourceAssets)) {
        const destinationAssets = path.join(target, IMAGE_ASSET_DIRECTORY);
        fs.mkdirSync(destinationAssets);
        createdDirectories.push(destinationAssets);
        for (const name of fs.readdirSync(sourceAssets)) {
          const file = path.join(sourceAssets, name);
          const stat = fs.lstatSync(file);
          if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('图片目录存在非普通文件，已停止迁移。');
          const destination = path.join(destinationAssets, name);
          fs.copyFileSync(file, destination, fs.constants.COPYFILE_EXCL);
          copied.push(destination);
        }
      }
      const sourceReference = path.join(this.location.directory, referenceVideoDirectory);
      if (fs.existsSync(sourceReference)) {
        this.copyReferenceTree(sourceReference, path.join(target, referenceVideoDirectory), copied, createdDirectories);
      }
      this.save({ directory: target });
      return target;
    } catch (error) {
      for (const file of copied.reverse()) fs.rmSync(file, { force: true });
      for (const directory of createdDirectories.reverse()) {
        try { fs.rmdirSync(directory); } catch { /* 只删除本次创建且已为空的目录 */ }
      }
      this.migrationError = userFacingError(error, '目标目录无法写入，仍使用原存储地址。');
      return this.location.directory;
    }
  }
}
