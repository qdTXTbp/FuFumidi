"""Synthetic audio only. No model, device or personal files required."""
import contextlib
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_cover as cover
import cover_mix as mix


class CoverStudioTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.voc, self.inst = self.root / "voice.wav", self.root / "music.wav"
        x = np.arange(mix.SR) / mix.SR
        sf.write(self.voc, 0.18 * np.sin(x * 440 * np.pi), mix.SR)
        sf.write(self.inst, np.stack([0.2 * np.sin(x * 220 * np.pi),
                                     0.1 * np.sin(x * 330 * np.pi)], axis=1), mix.SR)

    def test_preserve_stereo_and_dry(self):
        path = self.root / 'out.wav'
        for wet, pan in [(0, -1), (0.35, 1)]:
            info = mix.mix_song([self.voc], self.inst, self.voc, str(path),
                                [(0, 1)], reverb_wet=wet, vocal_pan=pan, doubling=True)
            stereo, _ = sf.read(path)
            self.assertEqual(stereo.shape, (mix.SR, 2))
            self.assertLess(np.max(np.abs(stereo)), 0.9)
            self.assertGreater(np.std(stereo[:, 0] - stereo[:, 1]), 0.05)
            dry, _ = sf.read(info['dry'])
            np.testing.assert_allclose(dry, sf.read(self.voc)[0], atol=2e-7)

    def test_published_stems_survive_cache_reuse_and_collisions(self):
        occupied = self.root / 'take_伴奏.wav'
        occupied.write_bytes(b'keep')
        original = [f.read_bytes() for f in (self.voc, self.inst)]
        with tempfile.TemporaryDirectory(dir=self.root) as folder:
            outputs = [shutil.copyfile(f, Path(folder) / f.name) for f in (self.inst, self.voc)]
            out, dry, doc, tracks = cover._publish_cover(
                folder, str(self.root), 'take', {}, *outputs, (self.voc, self.inst))
        for f in (self.voc, self.inst):
            f.write_bytes(b'overwritten cache')
        self.assertEqual(occupied.read_bytes(), b'keep')
        self.assertTrue(all(Path(f).name.startswith('take (2)') for f in [out, dry, doc, *tracks]))
        self.assertEqual([Path(f).read_bytes() for f in tracks], original)

    def test_pause_detection_across_buffers_and_content_key(self):
        import audio_probe
        sr = 8000
        signal = np.full(sr * 7, 0.17)
        signal[:sr // 2] = 0
        signal[sr * 2:sr * 2 + 1600] = 0
        signal[sr * 4:sr * 5] = 0.003
        signal[sr * 6:] = 0
        sf.write(self.voc, signal, sr)
        a, b, c = {}, {}, {}
        audio_probe.waveform(str(self.voc), 7, analysis=a)
        shutil.copyfile(self.voc, self.inst)
        audio_probe.waveform(str(self.inst), 7, analysis=b)
        self.assertEqual(a['pauses'], [[0, 0.5], [4, 5], [6, 7]])
        self.assertEqual(a['fingerprint'], b['fingerprint'])
        sf.write(self.inst, -signal, sr)
        audio_probe.waveform(str(self.inst), 7, analysis=c)
        self.assertNotEqual(a['fingerprint'], c['fingerprint'])

    def test_master_ceiling_and_silence_guard(self):
        out = str(self.root / 'output.wav')
        original = sf.read(self.voc)[0]
        sf.write(self.inst, np.zeros(mix.SR), mix.SR)
        for level in [0, .00005, .1, 1]:
            sf.write(self.voc, level * original, mix.SR, subtype='FLOAT')
            stats = mix.mix_song([self.voc], self.inst, self.voc, out, [(0, 1)], log=lambda msg: None,
                                 reverb_wet=0, compression=0, ceiling_db=-6)
            audio = sf.read(out)[0]
            self.assertLessEqual(np.max(np.abs(audio)), 10 ** (-6 / 20) + 2e-7)
            self.assertLessEqual(stats['master_gain_db'], 12)
            if level == 0:
                self.assertIsNone(stats['peak_dbfs'])
                self.assertEqual(np.max(np.abs(audio)), 0)
            elif level < .001:
                self.assertEqual(stats['master_gain_db'], 0)
                self.assertLess(np.max(np.abs(audio)), .0001)
            elif level == 1:
                self.assertAlmostEqual(stats['peak_dbfs'], -6, places=1)
        without_boost = mix.mix_song([self.voc], self.inst, self.voc, out, [(0, 1)], log=lambda msg: None,
                                      auto_level=False, ceiling_db=-1, compression=.5)
        self.assertEqual(without_boost['master_gain_db'], 0)
        with self.assertRaises(ValueError):
            mix.mix_song([self.voc], self.inst, self.voc, out, [(0, 1)], compression=2)

    def test_weak_inference_not_boosted_to_reference_level(self):
        ref = self.root / 'ref.wav'
        shutil.copyfile(self.voc, ref)
        sf.write(self.voc, sf.read(ref)[0] * .0001, mix.SR, subtype='FLOAT')
        report = mix.mix_song([self.voc], self.inst, ref, str(self.root / 'limited.wav'), [(0,1)],
                              log=lambda msg: None)
        self.assertTrue(report['match_limited'])
        self.assertEqual(report['level_match_db'], 0)

    def test_waveform_stream(self):
        import audio_probe
        proxy = np.zeros(8000)
        proxy[4000:] = 0.5
        sf.write(self.voc, proxy, 8000)
        peaks = audio_probe.waveform(str(self.voc), 1.0)
        self.assertEqual(len(peaks), 960)
        self.assertEqual(max(peaks[:475]), 0)
        self.assertGreater(min(peaks[485:]), 0.49)

    def test_segment_plan_guards(self):
        from cover_segments import parse_plan
        row = dict(start=0, end=0.5, model='a', transpose=1)
        for invalid in [[], [dict(row, model='../X')], [dict(row, start=-1)],
                        [dict(row, harmony='a')], [dict(row, transpose=48)],
                        [dict(row, end=0.1)], [row, dict(row, start=0.1)]]:
            with self.assertRaises(ValueError):
                parse_plan(json.dumps(invalid))

    def test_float_cache_ignores_peak_timestamp_but_observes_sample_and_model_changes(self):
        source = self.root / 'context.wav'
        samples = np.zeros(66000, dtype=np.float32)
        sf.write(source, samples, mix.SR, subtype='FLOAT')
        before = cover._audio_sig(source)
        data = bytearray(source.read_bytes())
        peak = data.find(b'PEAK')
        if peak >= 0:
            data[peak + 12] ^= 1
            source.write_bytes(data)
            self.assertEqual(before, cover._audio_sig(source))
        samples[-1] = 0.2
        sf.write(source, samples, mix.SR, subtype='FLOAT')
        self.assertNotEqual(before, cover._audio_sig(source))
        model = self.root / 'demo.pth'
        model.write_bytes(b'one')
        cache = {}
        with patch.object(cover, '_file_sig', wraps=cover._file_sig) as sha:
            signature = cover._model_sig(self.root, cache)
            self.assertEqual(signature, cover._model_sig(self.root, cache))
            self.assertEqual(sha.call_count, 1)
            model.write_bytes(b'changed')
            self.assertNotEqual(signature, cover._model_sig(self.root, cache))
            self.assertEqual(sha.call_count, 2)

    def test_segments_and_duet_with_partial_cache(self):
        source = self.root / 'source.wav'
        sf.write(source, np.zeros((mix.SR * 4, 2)), mix.SR)
        before = source.read_bytes()
        models = {name: self.root / name for name in ['alpha', 'beta']}
        for folder in models.values():
            folder.mkdir()
        calls = []

        def infer(voc, model_dir, target, params, device, log, job, voice_sig):
            calls.append((Path(model_dir).name, params['transpose']))
            level = 0.5 if Path(model_dir).name == 'alpha' else -0.25
            sf.write(target, np.full(round(sf.info(voc).duration * 32000), level), 32000)
            return {'device': 'cpu'}

        rows = [dict(start=0.5, end=1.5, model='alpha', transpose=0),
                dict(start=1.5, end=2.5, model='beta', transpose=2, harmony='alpha')]

        def render():
            stdout = io.StringIO()
            args = ['cover', 'all', str(source), '--outdir', str(self.root), '--no-separate',
                    '--rvc-model', 'alpha', '--segments', json.dumps(rows)]
            with patch.object(sys, 'argv', args), contextlib.redirect_stdout(stdout), \
                    patch.object(cover, 'resolve_rvc_model', side_effect=lambda m: (str(models[m]), {})), \
                    patch.object(cover, '_run_segment', side_effect=infer):
                self.assertEqual(cover.main(), 0, stdout.getvalue())
            return json.loads(stdout.getvalue().split('###RESULT ')[-1])

        first = render()
        data, sr = sf.read(first['out'])
        self.assertEqual(data.shape, (sr * 4, 2))
        self.assertEqual(np.max(np.abs(data[:sr // 2])), 0)
        self.assertEqual(np.max(np.abs(data[5 * sr // 2:])), 0)
        self.assertAlmostEqual(data[sr, 0], 0.5, places=3)
        self.assertAlmostEqual(data[2 * sr, 0], 0.125, places=3)
        # At the join adjacent takes must not cross through the silent original.
        self.assertGreater(np.min(data[int(1.49 * sr):int(1.54 * sr), 0]), 0.12)
        self.assertEqual(first['info']['segments'][1]['harmonyDb'], 0)
        rows[1]['harmonyDb'] = 0
        same = render()
        np.testing.assert_array_equal(sf.read(same['out'])[0], data)
        rows[0]['harmonyDb'] = -24  # 独唱段不受影响。
        rows[1]['harmonyDb'] = -6.75
        balanced = render()
        self.assertEqual(balanced['info']['cached'], 3)
        self.assertEqual(balanced['info']['segments'][1]['harmonyDb'], -6.75)
        self.assertEqual(calls, [('alpha', 0), ('beta', 2), ('alpha', 2)])
        changed = sf.read(balanced['out'])[0]
        np.testing.assert_array_equal(changed[:sr], data[:sr])
        ratio = 10 ** (-6.75 / 20)
        self.assertAlmostEqual(changed[2 * sr, 0], (-.25 + .5 * ratio) / (1 + ratio), places=4)
        notes = Path(balanced['readme']).read_text(encoding='utf8')
        self.assertEqual(notes.count('合唱相对主唱'), 1)
        self.assertIn('合唱相对主唱 -6.75 dB', notes)
        rows[0]['transpose'] = 4
        second = render()
        self.assertEqual(second['info']['cached'], 2)
        self.assertEqual(calls, [('alpha', 0), ('beta', 2), ('alpha', 2), ('alpha', 4)])
        self.assertEqual(source.read_bytes(), before)

    def test_preview_minimum_tail_and_out_of_range(self):
        clip = cover._clip_preview(str(self.voc), str(self.root), 'exact', .9)
        self.assertEqual(sf.info(clip).frames, 4410)
        for i, start in enumerate([.95, 1.5]):
            with self.assertRaisesRegex(ValueError, '试听'):
                cover._clip_preview(str(self.voc), str(self.root), 'past' + str(i), start)

    def test_mixed_preview_and_delivery_with_explicit_stems(self):
        args = ['cover', 'all', str(self.voc), '--vocals', str(self.voc), '--instrumental', str(self.inst),
                '--outdir', str(self.root), '--name', 'duet', '--rvc-model', 'demo', '--preview-start', '0.25',
                '--ceiling-db', '-4', '--compression', '0.5', '--no-auto-level']
        stdout = io.StringIO()
        with patch.object(sys, 'argv', args), contextlib.redirect_stdout(stdout), \
                patch.object(cover, 'do_rvc', side_effect=lambda src,*a,**k: (src, {'device':'cpu'})), \
                patch.object(cover, 'resolve_rvc_model', return_value=('demo', {'name':'demo'})):
            self.assertEqual(cover.main(), 0, stdout.getvalue())
        result = json.loads(stdout.getvalue().split('###RESULT ')[-1])
        for key in ['out','dry','vocals','instrumental']:
            self.assertEqual(Path(result[key]).parent, self.root / '试听')
            self.assertAlmostEqual(sf.info(result[key]).duration, .75, places=3)
        info = result['info']
        self.assertAlmostEqual(info['seconds'], .75, places=5)
        self.assertEqual(info['compression'], .5)
        self.assertFalse(info['auto_level'])
        self.assertLessEqual(info['peak_dbfs'], -4)
        self.assertAlmostEqual(20*np.log10(np.max(np.abs(sf.read(result['out'])[0]))), info['peak_dbfs'], places=2)
        self.assertIn('-4 dBFS', Path(result['readme']).read_text(encoding='utf8'))
        self.assertFalse((self.root / 'state.json').exists())

    def test_preview_and_complete_are_isolated(self):
        source = self.root / 'song.wav'
        sf.write(source, np.concatenate([np.zeros(mix.SR), np.full(mix.SR * 16, 0.1)]), mix.SR)
        before = source.read_bytes()
        model = self.root / 'mock'
        model.mkdir()
        calls = []

        def infer(voc, model_dir, target, params, device, log):
            calls.append(sf.info(voc).duration)
            shutil.copyfile(voc, target)
            return {'device': 'cpu'}

        def run(*extra):
            stdout = io.StringIO()
            args = ['cover', 'all', str(source), '--outdir', str(self.root), '--no-separate',
                    '--rvc-model', 'test', '--name', 'song', *extra]
            with patch.object(sys, 'argv', args), contextlib.redirect_stdout(stdout), \
                    patch.object(cover, 'resolve_rvc_model', return_value=(str(model), {})), \
                    patch.object(cover, '_run_rvc', side_effect=infer):
                self.assertEqual(cover.main(), 0, stdout.getvalue())
            return json.loads(stdout.getvalue().split('###RESULT ')[-1])

        whole = run()
        self.assertNotEqual(whole['out'], str(source))
        state = (self.root / 'state.json').read_bytes()
        clip = run('--preview-start', '1')
        self.assertEqual(clip['info']['preview_start'], 1)
        self.assertEqual(sf.info(clip['out']).frames, 15 * mix.SR)
        self.assertGreater(sf.read(clip['out'])[0][0], 0.09)
        self.assertEqual((self.root / 'state.json').read_bytes(), state)
        second = run('--backing-db', '-3')
        self.assertTrue(second['info']['rvc_reused'])
        self.assertEqual(calls, [17, 15])
        self.assertEqual(source.read_bytes(), before)
        self.assertNotEqual(whole['out'], second['out'])


if __name__ == '__main__':
    unittest.main()
