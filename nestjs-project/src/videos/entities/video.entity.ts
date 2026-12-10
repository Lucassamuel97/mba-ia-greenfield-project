import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type ValueTransformer,
} from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';

export enum VideoStatus {
  /** Created; the file upload has not been completed yet. */
  DRAFT = 'draft',
  /** Upload completed; waiting for or being handled by the worker. */
  PROCESSING = 'processing',
  READY = 'ready',
  ERROR = 'error',
}

// PostgreSQL returns bigint as a string, because it can exceed what a
// JavaScript number holds exactly. File sizes are capped far below that
// limit, so the entity exposes them as numbers.
const bigintAsNumber: ValueTransformer = {
  to: (value: number | null | undefined) => value,
  from: (value: string | null | undefined) =>
    value === null || value === undefined ? value : Number(value),
};

@Entity('videos')
export class Video {
  /** Internal id: names the objects in storage and never appears in a route. */
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'uuid' })
  channel_id: string;

  /** The id used in URLs: 11 random URL-safe characters. */
  @Column({ type: 'varchar', length: 11, unique: true })
  public_id: string;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'varchar', length: 255 })
  original_filename: string;

  @Column({ type: 'varchar', length: 100 })
  content_type: string;

  /** Size the client declared when creating the draft. */
  @Column({ type: 'bigint', transformer: bigintAsNumber })
  declared_size_bytes: number;

  /** Size of the stored object, read from storage when the upload completes. */
  @Column({ type: 'bigint', nullable: true, transformer: bigintAsNumber })
  size_bytes: number | null;

  @Column({ type: 'enum', enum: VideoStatus, default: VideoStatus.DRAFT })
  status: VideoStatus;

  /** Multipart upload in progress; cleared when the upload completes. */
  @Column({ type: 'text', nullable: true })
  upload_id: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  thumbnail_key: string | null;

  @Column({ type: 'double precision', nullable: true })
  duration_seconds: number | null;

  @Column({ type: 'integer', nullable: true })
  width: number | null;

  @Column({ type: 'integer', nullable: true })
  height: number | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  video_codec: string | null;

  /** Stays null when the file has no audio track. */
  @Column({ type: 'varchar', length: 50, nullable: true })
  audio_codec: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  container_format: string | null;

  /** Bits per second. */
  @Column({ type: 'integer', nullable: true })
  bitrate: number | null;

  /** Frames per second. */
  @Column({ type: 'double precision', nullable: true })
  frame_rate: number | null;

  /** Why processing failed; set only when `status` is `error`. */
  @Column({ type: 'varchar', length: 50, nullable: true })
  failure_reason: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @ManyToOne(() => Channel, (channel) => channel.videos)
  @JoinColumn({ name: 'channel_id' })
  channel: Channel;
}
