package jp.gekko13.backend;

import java.util.Optional;

import org.springframework.stereotype.Component;

/** secure の版。防御を外すエンドポイントを持たない。 */
@Component
class SecureDefenses implements Defenses {

	@Override
	public boolean enabled(String id) {
		return true;
	}

	@Override
	public Optional<String> variant(String id) {
		return Optional.empty();
	}

}
