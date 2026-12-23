#!/usr/bin/env node
/** Holds the native helper for computer use. Started on demand by a LaunchAgent, so that one macOS permission serves all agents. */
import {spawn} from 'node:child_process';
import {ensureBase,paths} from './config.mjs';import {buildHelper,helperPaths} from './computer.mjs';
const P=ensureBase(paths()),h=helperPaths(P),c=spawn(buildHelper(P),[h.socket,h.policy],{stdio:'ignore'});
for(const s of ['SIGTERM','SIGINT'])process.on(s,()=>c.kill('SIGTERM'));
c.on('exit',code=>process.exit(code??0));c.on('error',()=>process.exit(1));
