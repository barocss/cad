import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIVE_AXIS_CAM_DEFAULTS,
  FIVE_AXIS_PRESETS,
  evaluateFiveAxisCam,
} from '../src/ui/fiveAxisCamPanelModel';

test('5-Axis Simultaneous Swarf CAM & RTCP Post (#3199): generates smoothed impeller swarf & Fanuc/Siemens RTCP G-code', () => {
  for (const preset of FIVE_AXIS_PRESETS) {
    const fanuc = evaluateFiveAxisCam({
      ...FIVE_AXIS_CAM_DEFAULTS,
      presetId: preset.id,
      dialect: 'fanuc-g43.4',
      feedMMPerMin: preset.defaultFeedMMPerMin,
    });
    assert.equal(fanuc.valid, true, `${preset.id} fanuc failed: ${fanuc.error}`);
    assert.ok(fanuc.waypoints.length >= 16);
    assert.ok(fanuc.gcodeText.includes('G43.4 H1'));

    const siemens = evaluateFiveAxisCam({
      ...FIVE_AXIS_CAM_DEFAULTS,
      presetId: preset.id,
      dialect: 'siemens-traori',
      feedMMPerMin: preset.defaultFeedMMPerMin,
    });
    assert.equal(siemens.valid, true);
    assert.ok(siemens.gcodeText.includes('TRAORI'));
    assert.ok(siemens.gcodeText.includes('A3='));
  }
});
