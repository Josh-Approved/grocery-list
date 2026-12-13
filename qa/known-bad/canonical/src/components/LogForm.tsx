// KNOWN-BAD FIXTURE — do not "fix" this. See ../../README.md.
import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { actions } from '../store/notes';

export function LogForm({ id, howWeMet, log }: { id: string; howWeMet: string; log: (n: string) => void }) {
  const [entry, setEntry] = useState('');
  // ux/commit-dismisses-keyboard: the entry is saved and cleared, and the
  // keyboard is left covering half the screen.
  const onLog = () => {
    log(entry);
    setEntry('');
  };
  return (
    <View>
      {/* ux/live-field-keeps-typing: see ../store/notes.ts */}
      <TextInput value={howWeMet} onChangeText={(v) => actions.setHowWeMet(id, v)} />
      <TextInput value={entry} onChangeText={setEntry} />
      <Pressable onPress={onLog}>
        <Text>Log</Text>
      </Pressable>
    </View>
  );
}
