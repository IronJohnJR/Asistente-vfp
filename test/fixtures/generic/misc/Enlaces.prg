#INCLUDE build.h
#INCLUDE "erroresFTP.h"
#include NoExiste.h

SET PROCEDURE TO ComboListaDinamica, Firmas ADDITIVE
set classlib to ComboListaDinamica add
SET PROCEDURE TO (tcRuta) ADDITIVE

&& SET PROCEDURE TO Firmas

define class Enlaces as ComboListaDinamica of ComboListaDinamica.prg
	* Enlaces a otros archivos: los usa el feature de document links.
	procedure Resolver
		local loCombo as ComboListaDinamica of ComboListaDinamica.prg
		local lcTexto
		lcTexto = "lista of Firmas.prg"
		do case
		case .t.
			do Firmas
		endcase
		do while .f.
		enddo
		do NoExisteNada
		loCombo = NewObject("ComboListaDinamica", "ComboListaDinamica.prg")
		return loCombo
	endproc
enddefine
